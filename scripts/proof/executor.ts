import { createPublicKey, verify } from "node:crypto";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { verifyAbsentClaim, type FinalizedBlock } from "./absence.js";
import { Transaction, VersionedTransaction, type Connection, type Signer, type TransactionInstruction } from "@solana/web3.js";
import { QUOTE_MAX_AGE_SECONDS, reconcileProofReceipt, type ProofEffects } from "@paritypilot/domain";
import { assertDevnetSendAllowed, messageDigest, normalizeProofReceipt, observeProofBalances, openReadClient, type NetworkConfig, type ProofWatch } from "@paritypilot/protocol";
import { ProofJournal, type Operation } from "./journal.js";
const { utils } = createRequire(import.meta.url)("@anchor-lang/core") as typeof import("@anchor-lang/core");
export class ProofBlocked extends Error {}
export class PreflightRejected extends ProofBlocked { constructor(message: string, readonly metrics?: { packetBytes: number | null; accountCount: number; instructionCount: number }) { super(message); } }
export type BuiltOperation = { instructions: TransactionInstruction[]; signer: Signer; watch: ProofWatch; effects: ProofEffects; quotedAtUnix?: number };
export class ProofExecutor {
  constructor(private readonly journal: ProofJournal, private readonly connection: Connection, private readonly network: NetworkConfig, private readonly observe = observeProofBalances, private readonly poll = { attempts: 25, delay: () => new Promise<void>(r => setTimeout(r, 1000)) }) {}
  private verifyLpWithdrawal(op: Operation, after: typeof op.before) {
    if (op.effects.kind !== "lp_withdrawal") return;
    const effect = op.effects, prior = op.before.states[effect.lpPosition], post = after.states[effect.lpPosition], marketBefore = op.before.states[effect.market], marketAfter = after.states[effect.market];
    if (!prior || prior.owner !== this.network.programId || !marketBefore || !marketAfter || marketBefore.owner !== this.network.programId || marketAfter.owner !== this.network.programId) throw new Error("LP or market state unavailable or owned by wrong program");
    if (post && (post.owner !== "11111111111111111111111111111111" || post.data !== "")) throw new Error("Withdrawn LP position was not closed");
    const coder = openReadClient(this.network).client.program.coder.accounts;
    const lp = coder.decode("lpPosition", Buffer.from(prior.data, "base64")) as import("@pm-amm/sdk").LpPositionAccount;
    const decodeMarket = (data: string) => coder.decode("market", Buffer.from(data, "base64")) as import("@pm-amm/sdk").MarketAccount;
    const a = decodeMarket(marketBefore.data), b = decodeMarket(marketAfter.data);
    if (lp.owner.toBase58() !== effect.wallet || lp.market.toBase58() !== effect.market || lp.shares.toString() !== effect.shares || a.totalLpShares.toString() !== effect.shares || b.totalLpShares.toString() !== "0") throw new Error("LP withdrawal share or identity mismatch");
  }
  private signed(op: Operation) {
    this.journal.verify(op);
    const tx = VersionedTransaction.deserialize(Buffer.from(op.rawTransaction, "base64"));
    const message = tx.message.serialize(), publicKey = tx.message.staticAccountKeys[0];
    if (!publicKey || tx.message.header.numRequiredSignatures !== 1 || !op.watch.wallets.includes(publicKey.toBase58()) || tx.version !== "legacy" || messageDigest(message) !== op.messageHash || utils.bytes.bs58.encode(tx.signatures[0]!) !== op.signature) throw new ProofBlocked("Signed checkpoint identity mismatch");
    const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), publicKey.toBuffer()]), format: "der", type: "spki" });
    if (!verify(null, message, key, tx.signatures[0]!)) throw new ProofBlocked("Checkpoint signature is invalid");
    return tx;
  }
  async run(id: string, build: () => Promise<BuiltOperation>) {
    let op = this.journal.run.operations[id];
    if (op) {
      this.signed(op);
      if (op.state === "reconciled" && op.result) { reconcileProofReceipt(op.before, op.result.after, op.result.receipt, op.effects); this.verifyLpWithdrawal(op, op.result.after); return op; }
      if (["broadcast_intent", "submitted", "unknown"].includes(op.state)) return this.reconcile(op);
      if (op.state === "preflight_failed") throw new PreflightRejected(op.issue ?? "Previously rejected preflight");
      // Even a prepared checkpoint is not automatically signed/rebroadcast on restart.
      throw new ProofBlocked(`Operation ${id} requires explicit investigation (${op.state}); no replacement transaction was built`);
    }
    if (Object.values(this.journal.run.operations).some(o => ["prepared", "broadcast_intent", "submitted", "unknown", "failed", "mismatch"].includes(o.state))) throw new ProofBlocked("Another proof operation is unresolved; reconcile it first");
    assertDevnetSendAllowed({ ...this.network, genesisHash: await this.connection.getGenesisHash() });
    const built = await build();
    const before = await this.observe(this.connection, this.network, built.watch, "confirmed");
    const latest = await this.connection.getLatestBlockhashAndContext("confirmed");
    const tx = new Transaction({ feePayer: built.signer.publicKey, recentBlockhash: latest.value.blockhash }).add(...built.instructions);
    const signed = new VersionedTransaction(tx.compileMessage()); signed.sign([built.signer]);
    let bytes: Uint8Array, packetBytes: number | null = null;
    try { packetBytes = 1 + 64 * signed.signatures.length + signed.message.serialize().length; if (packetBytes > 1232) throw new Error("Legacy transaction exceeds 1232 bytes"); bytes = signed.serialize(); }
    catch { throw new PreflightRejected(`Operation ${id} cannot fit the legacy transaction packet`, { packetBytes, accountCount: signed.message.staticAccountKeys.length, instructionCount: built.instructions.length }); }
    op = { id, signature: utils.bytes.bs58.encode(signed.signatures[0]!), messageHash: messageDigest(signed.message.serialize()), rawTransaction: Buffer.from(bytes).toString("base64"), lastValidBlockHeight: latest.value.lastValidBlockHeight, watch: built.watch, effects: built.effects, before, quotedAtUnix: built.quotedAtUnix ?? null, packetBytes: bytes.length, accountCount: signed.message.staticAccountKeys.length, expectedNetworkFeeLamports: null, state: "prepared", simulation: null };
    this.journal.put(op); // fsync before any broadcast is possible.
    this.signed(op);
    try {
      const fee = await this.connection.getFeeForMessage(signed.message, "confirmed");
      if (fee.value === null || !Number.isSafeInteger(fee.value) || fee.value < 0) throw new PreflightRejected("Network fee unavailable for exact signed message");
      op.expectedNetworkFeeLamports = String(fee.value);
      const simulation = await this.connection.simulateTransaction(signed, { sigVerify: true, replaceRecentBlockhash: false, commitment: "confirmed", minContextSlot: Number(before.slot) });
      op.simulation = { err: simulation.value.err, units: simulation.value.unitsConsumed ?? null, slot: simulation.context.slot, logs: simulation.value.logs ?? [] };
      if (simulation.value.err) throw new PreflightRejected("Exact signed transaction simulation failed");
      if (op.quotedAtUnix !== null && (Date.now() / 1000 - op.quotedAtUnix > QUOTE_MAX_AGE_SECONDS || Date.now() / 1000 < op.quotedAtUnix)) throw new PreflightRejected("Quote expired before broadcast");
      if (await this.connection.getBlockHeight("confirmed") > op.lastValidBlockHeight) throw new PreflightRejected("Signed transaction expired before broadcast");
      if (messageDigest(signed.message.serialize()) !== op.messageHash) throw new PreflightRejected("Simulation mutated the signed message");
    } catch (error) {
      op.state = "preflight_failed"; op.issue = error instanceof Error ? error.message : "Simulation unavailable"; this.journal.put(op);
      throw new PreflightRejected(op.issue);
    }
    assertDevnetSendAllowed({ ...this.network, genesisHash: await this.connection.getGenesisHash() });
    if (op.quotedAtUnix !== null && (Date.now() / 1000 - op.quotedAtUnix > QUOTE_MAX_AGE_SECONDS || Date.now() / 1000 < op.quotedAtUnix)) {
      op.state = "preflight_failed"; op.issue = "Quote expired during final network verification"; this.journal.put(op); throw new PreflightRejected(op.issue);
    }
    op.state = "broadcast_intent"; this.journal.put(op);
    try {
      const signature = await this.connection.sendRawTransaction(bytes, { skipPreflight: false, maxRetries: 0, preflightCommitment: "confirmed" });
      if (signature !== op.signature) throw new Error("RPC returned a different signature");
      op.state = "submitted"; this.journal.put(op);
    } catch {
      op.state = "unknown"; op.issue = "Broadcast response unavailable or inconsistent; reconcile recorded signature only"; this.journal.put(op);
      throw new ProofBlocked(op.issue);
    }
    return this.reconcile(op);
  }
  async releaseExpiredAbsentClaim(original: Operation) {
    const signed = this.signed(original);
    if (this.journal.run.id !== "33c6e617-f055-43e6-aeeb-4a3c82abb62d" || original.id !== "recovery:claim:builder:1" || original.state !== "unknown" || original.effects.kind !== "claim" || !original.seal) throw new ProofBlocked("Not the reviewed unknown claim");
    assertDevnetSendAllowed({ ...this.network, genesisHash: await this.connection.getGenesisHash() });
    if ((await this.connection.getSignatureStatuses([original.signature], { searchTransactionHistory: true })).value[0]) throw new ProofBlocked("Signature history exists; reconcile it instead");
    const slot = Number(original.before.slot);
    if (!Number.isSafeInteger(slot) || slot < 0 || await this.connection.getBlockHeight("finalized") <= original.lastValidBlockHeight) throw new ProofBlocked("Finalized expiry is not established");
    // The claimed account state must still be unchanged, including both watched wallets and SOL fees.
    const after = await this.observe(this.connection, this.network, original.watch, "finalized", slot);
    if (!isDeepStrictEqual(original.before.wallets, after.wallets) || !isDeepStrictEqual(original.before.accounts, after.accounts)) throw new ProofBlocked("Watched balances changed since the checkpoint");
    const request = async (body: unknown): Promise<unknown> => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try { const response = await fetch(this.network.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(45_000) }); if (!response.ok) throw new Error("RPC unavailable"); return await response.json(); }
        catch { if (attempt === 2) throw new ProofBlocked("Finalized block RPC unavailable"); await new Promise(r => setTimeout(r, 1000 * (attempt + 1))); }
      }
      throw new ProofBlocked("Finalized block RPC unavailable");
    };
    // The journal's pre-send observation slot may be later than the slot that
    // supplied the transaction blockhash. Search a bounded finalized window
    // for that exact canonical blockhash before proving the validity range.
    const listing = await request({ jsonrpc: "2.0", id: 1, method: "getBlocks", params: [Math.max(0, slot - 100), slot + 500, { commitment: "finalized" }] }) as { result?: unknown };
    if (!Array.isArray(listing.result) || listing.result.some(x => !Number.isSafeInteger(x))) throw new ProofBlocked("Finalized block listing unavailable");
    const slots = listing.result as number[], blocks: FinalizedBlock[] = [];
    for (let i = 0; i < slots.length; i += 10) {
      const part = slots.slice(i, i + 10);
      const response = await request(part.map(n => ({ jsonrpc: "2.0", id: n, method: "getBlock", params: [n, { commitment: "finalized", transactionDetails: "signatures", rewards: false, maxSupportedTransactionVersion: 0 }] }))) as Array<{ id: number; result?: Omit<FinalizedBlock, "slot"> }>;
      if (!Array.isArray(response) || response.length !== part.length) throw new ProofBlocked("Incomplete finalized block batch");
      const rows = new Map(response.map(r => [r.id, r.result]));
      for (const n of part) {
        const b = rows.get(n); if (!b) throw new ProofBlocked("Missing finalized block");
        blocks.push({ slot: n, blockhash: b.blockhash, parentSlot: b.parentSlot, blockHeight: b.blockHeight, signatures: b.signatures });
        if (b.blockHeight > original.lastValidBlockHeight) break;
      }
      if (blocks.at(-1)!.blockHeight > original.lastValidBlockHeight) break;
    }
    const evidence = verifyAbsentClaim(blocks, { anchorSlot: slot, anchorHash: signed.message.recentBlockhash, lastValidBlockHeight: original.lastValidBlockHeight, signature: original.signature });
    // Preserve the original signed bytes and seal lineage; this means absent from the verified finalized chain, not a failed receipt.
    original.absenceEvidence = { ...evidence, previousSeal: original.seal, observedSlot: after.slot };
    original.state = "expired_absent"; original.issue = "Signature absent from verified finalized validity window; no receipt inferred"; this.journal.put(original);
    return original;
  }
  async releaseExpiredAbsentFinalAttach(original: Operation) {
    const signed = this.signed(original);
    const identity = this.journal.run.identity as { groups?: { trading?: { id?: number } } };
    const expectedId = `${identity.groups?.trading?.id}:attach:2`;
    if (original.id !== expectedId || original.state !== "unknown" || original.effects.kind !== "exact" || original.effects.tokenDeltas.length !== 0 || !original.seal) throw new ProofBlocked("Only the unknown third-leg attachment of this proof group can use this recovery");
    assertDevnetSendAllowed({ ...this.network, genesisHash: await this.connection.getGenesisHash() });
    if ((await this.connection.getSignatureStatuses([original.signature], { searchTransactionHistory: true })).value[0]) throw new ProofBlocked("Signature history exists; reconcile it instead");
    const slot = Number(original.before.slot);
    if (!Number.isSafeInteger(slot) || slot < 0 || await this.connection.getBlockHeight("finalized") <= original.lastValidBlockHeight) throw new ProofBlocked("Finalized expiry is not established");
    const after = await this.observe(this.connection, this.network, original.watch, "finalized", slot);
    const groupAddress = original.watch.stateAccounts.find(address => original.before.states[address]?.data && original.before.states[address]?.owner === this.network.programId);
    if (!groupAddress || !isDeepStrictEqual(original.before.states, after.states)) throw new ProofBlocked("The finalized watched market state changed; attachment absence is unsafe to release");
    const request = async (body: unknown): Promise<unknown> => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try { const response = await fetch(this.network.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(45_000) }); if (!response.ok) throw new Error("RPC unavailable"); return await response.json(); }
        catch { if (attempt === 2) throw new ProofBlocked("Finalized block RPC unavailable"); await new Promise(r => setTimeout(r, 1000 * (attempt + 1))); }
      }
      throw new ProofBlocked("Finalized block RPC unavailable");
    };
    const listing = await request({ jsonrpc: "2.0", id: 1, method: "getBlocks", params: [slot, slot + 300, { commitment: "finalized" }] }) as { result?: unknown };
    if (!Array.isArray(listing.result) || listing.result.some(x => !Number.isSafeInteger(x))) throw new ProofBlocked("Finalized block listing unavailable");
    const slots = listing.result as number[], blocks: FinalizedBlock[] = [];
    for (let i = 0; i < slots.length; i += 10) {
      const part = slots.slice(i, i + 10);
      const response = await request(part.map(n => ({ jsonrpc: "2.0", id: n, method: "getBlock", params: [n, { commitment: "finalized", transactionDetails: "signatures", rewards: false, maxSupportedTransactionVersion: 0 }] }))) as Array<{ id: number; result?: Omit<FinalizedBlock, "slot"> }>;
      if (!Array.isArray(response) || response.length !== part.length) throw new ProofBlocked("Incomplete finalized block batch");
      const rows = new Map(response.map(r => [r.id, r.result]));
      for (const n of part) { const block = rows.get(n); if (!block) throw new ProofBlocked("A finalized slot in the validity window is unavailable"); blocks.push({ ...block, slot: n }); }
    }
    const anchorIndex = blocks.findIndex(block => block.blockhash === signed.message.recentBlockhash);
    if (anchorIndex < 0) throw new ProofBlocked("Transaction blockhash is not found in the bounded finalized chain window");
    let endIndex = anchorIndex;
    while (endIndex < blocks.length && blocks[endIndex]!.blockHeight <= original.lastValidBlockHeight) endIndex++;
    if (endIndex >= blocks.length) throw new ProofBlocked("Finalized signature validity window is not fully covered");
    const range = blocks.slice(anchorIndex, endIndex + 1);
    const evidence = verifyAbsentClaim(range, { anchorSlot: range[0]!.slot, anchorHash: signed.message.recentBlockhash, lastValidBlockHeight: original.lastValidBlockHeight, signature: original.signature });
    original.absenceEvidence = { ...evidence, previousSeal: original.seal, observedSlot: after.slot };
    original.state = "expired_absent"; original.issue = "Third-leg attach signature absent from verified finalized validity window; no receipt inferred"; this.journal.put(original);
    return original;
  }
  async recoverSelfCreatorMismatch(original: Operation) {
    this.signed(original);
    if (original.state !== "mismatch" || original.issue !== "Vault and fee transfers do not conserve collateral input" || original.effects.kind !== "swaps" || original.effects.swaps.length !== 1 || original.effects.swaps[0]?.creator !== null || !original.seal) throw new ProofBlocked("Operation is not an eligible self-creator fee mismatch");
    const op = structuredClone(original);
    return this.reconcile(op, { kind: "self_creator_fee", previousSeal: original.seal, previousIssue: original.issue, recoveredAt: new Date().toISOString() });
  }
  async reconcile(op: Operation, recovery?: NonNullable<Operation["recovery"]>) {
    this.signed(op);
    assertDevnetSendAllowed({ ...this.network, genesisHash: await this.connection.getGenesisHash() });
    if (["failed", "preflight_failed", "prepared"].includes(op.state) || (op.state === "mismatch" && !recovery)) throw new ProofBlocked(`Operation ${op.id} requires investigation (${op.state})`);
    for (let i = 0; i < this.poll.attempts; i++) {
      try {
        const statuses = await this.connection.getSignatureStatuses([op.signature], { searchTransactionHistory: true });
        const status = statuses.value[0];
        if (status?.confirmationStatus === "finalized") {
          const raw = await this.connection.getTransaction(op.signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 });
          const parsed = await this.connection.getParsedTransaction(op.signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 });
          if (raw?.meta && parsed?.meta) {
            if (raw.transaction.signatures[0] !== op.signature || messageDigest(raw.transaction.message.serialize()) !== op.messageHash || raw.slot !== status.slot || parsed.slot !== raw.slot || JSON.stringify(status.err) !== JSON.stringify(parsed.meta?.err)) {
              op.state = "mismatch"; op.issue = "Finalized transaction differs from recorded checkpoint"; if (!recovery) this.journal.put(op); throw new ProofBlocked(op.issue);
            }
            const receipt = normalizeProofReceipt(parsed, op.signature, op.watch);
            if (receipt.feeLamports !== op.expectedNetworkFeeLamports) { op.state = "mismatch"; op.issue = "Finalized network fee differs from exact-message fee read"; if (!recovery) this.journal.put(op); throw new ProofBlocked(op.issue); }
            const after = await this.observe(this.connection, this.network, op.watch, "finalized", raw.slot);
            let measurements;
            try { measurements = reconcileProofReceipt(op.before, after, receipt, op.effects); if (!receipt.failed) this.verifyLpWithdrawal(op, after); }
            catch (error) { op.state = "mismatch"; op.issue = error instanceof Error ? error.message : "Balance evidence mismatch"; if (!recovery) this.journal.put(op); throw new ProofBlocked(op.issue); }
            if (recovery && receipt.failed) throw new ProofBlocked("Failed transaction cannot be recovered as a self-creator swap");
            if (recovery) op.recovery = recovery;
            op.result = { after, receipt, measurements }; op.state = receipt.failed ? "failed" : "reconciled"; delete op.issue; this.journal.put(op);
            if (receipt.failed) throw new ProofBlocked(`Operation ${op.id} failed on chain; token rollback and fee reconciled, no automatic retry`);
            return op;
          }
        }
      } catch (error) {
        if (error instanceof ProofBlocked) throw error;
        // Conflicting state is never converted into success or a new attempt.
        op.issue = error instanceof Error ? error.message : "Reconciliation data unavailable";
      }
      if (i + 1 < this.poll.attempts) await this.poll.delay();
    }
    if (recovery) throw new ProofBlocked("Recovery could not independently verify finalized evidence; original mismatch remains locked");
    op.state = "unknown"; op.issue ??= "Finalized receipt not available; blockhash expiry or absent history does not prove failure"; this.journal.put(op);
    throw new ProofBlocked(op.issue);
  }
}
