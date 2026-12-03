import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { Keypair, SystemProgram, TransactionInstruction, VersionedTransaction, type Connection, type ParsedTransactionWithMeta } from "@solana/web3.js";
import { DEVNET_GENESIS_HASH, DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID, type ProofObservation } from "@paritypilot/protocol";
import { ProofJournal, digest, type ProofRun } from "../../proof/journal.js";
import { ProofExecutor, PreflightRejected } from "../../proof/executor.js";
const { utils } = createRequire(import.meta.url)("@anchor-lang/core") as typeof import("@anchor-lang/core");
function fixture() {
 const directory = mkdtempSync(join(tmpdir(), "parity-proof-")), path = join(directory, "run.json"), signer = Keypair.generate();
 const wallet = signer.publicKey.toBase58(), mint = DEVNET_MUSDC_MINT;
 const network = { cluster: "devnet", rpcUrl: "http://localhost:8899", programId: PREDICT_PROGRAM_ID, collateralMint: mint };
 const identity = { wallet, network }, initial: ProofRun = { schema: 2, runner: "checkpointed-proof-v2", id: "fixture", identity, identitySeal: digest(identity), context: {}, operations: {}, notes: {}, complete: false };
 const journal = new ProofJournal(path, initial);
 const snapshot = (post: boolean): ProofObservation => ({ decimals: 6, slot: post ? "12" : "10", wallets: { [wallet]: { lamports: post ? "995" : "1000", tokens: { [mint]: "0" }, nonAssociated: {} } }, accounts: {}, states: {} });
 let sendCalls = 0, buildCalls = 0, landed = false, throwSend = false, failed = false, metadataMissing = false, wrongBalance = false;
 let raw: VersionedTransaction | null = null;
 const status = () => landed && raw ? { slot: 11, confirmations: null, confirmationStatus: "finalized", err: failed ? { InstructionError: [0, "fixture_failure"] } : null } : null;
 const connection = {
  getGenesisHash: async () => DEVNET_GENESIS_HASH,
  getLatestBlockhashAndContext: async () => ({ context: { slot: 10 }, value: { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 100 } }),
  getBlockHeight: async () => 20,
  getFeeForMessage: async () => ({ context: { slot: 10 }, value: 5 }),
  simulateTransaction: async (tx: VersionedTransaction, config: { sigVerify: boolean; replaceRecentBlockhash: boolean }) => {
   assert.equal(config.sigVerify, true); assert.equal(config.replaceRecentBlockhash, false);
   assert.equal(journal.run.operations.step?.rawTransaction, Buffer.from(tx.serialize()).toString("base64"));
   return { context: { slot: 10 }, value: { err: null, logs: [], unitsConsumed: 123 } };
  },
  sendRawTransaction: async (bytes: Uint8Array) => {
   sendCalls++; raw = VersionedTransaction.deserialize(bytes);
   const persisted = new ProofJournal(path).run.operations.step!;
   assert.equal(persisted.state, "broadcast_intent"); assert.equal(persisted.signature, utils.bytes.bs58.encode(raw.signatures[0]!));
   assert.equal(persisted.rawTransaction, Buffer.from(bytes).toString("base64"));
   if (throwSend) throw new Error("fixture timeout after RPC received bytes");
   return utils.bytes.bs58.encode(raw.signatures[0]!);
  },
  getSignatureStatuses: async (_signatures: string[], config: { searchTransactionHistory: boolean }) => { assert.equal(config.searchTransactionHistory, true); return { context: { slot: 12 }, value: [status()] }; },
  getTransaction: async () => raw && landed ? { slot: 11, transaction: { signatures: [utils.bytes.bs58.encode(raw.signatures[0]!)], message: raw.message }, meta: metadataMissing ? null : { err: status()?.err } } : null,
  getParsedTransaction: async (): Promise<ParsedTransactionWithMeta | null> => raw && landed ? { slot: 11, blockTime: 1, transaction: { signatures: [utils.bytes.bs58.encode(raw.signatures[0]!)], message: { accountKeys: raw.message.staticAccountKeys.map((pubkey, i) => ({ pubkey, signer: i === 0, writable: true })), instructions: [], recentBlockhash: raw.message.recentBlockhash } }, meta: metadataMissing ? null : { err: status()?.err ?? null, fee: 5, preTokenBalances: [], postTokenBalances: [], preBalances: raw.message.staticAccountKeys.map((_, i) => i === 0 ? 1000 : 0), postBalances: raw.message.staticAccountKeys.map((_, i) => i === 0 ? 995 : 0) } } : null,
 } as unknown as Connection;
 const observe = async (_connection: Connection, _network: unknown, _watch: unknown, commitment: string) => { const s = snapshot(commitment === "finalized"); if (wrongBalance && commitment === "finalized") s.wallets[wallet]!.lamports = "994"; return s; };
 const executor = (j = journal) => new ProofExecutor(j, connection, network, observe, { attempts: 1, delay: async () => {} });
 const build = async () => { buildCalls++; return { instructions: [SystemProgram.transfer({ fromPubkey: signer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 0 })], signer, watch: { wallets: [wallet], mints: [mint], tokenAccounts: [], stateAccounts: [] }, effects: { kind: "exact" as const, tokenDeltas: [] } }; };
 return { directory, path, journal, signer, executor, build, connection, counts: () => ({ sendCalls, buildCalls }), set: (values: { landed?: boolean; throwSend?: boolean; failed?: boolean; metadataMissing?: boolean; wrongBalance?: boolean }) => { landed = values.landed ?? landed; throwSend = values.throwSend ?? throwSend; failed = values.failed ?? failed; metadataMissing = values.metadataMissing ?? metadataMissing; wrongBalance = values.wrongBalance ?? wrongBalance; }, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}
test("checkpoint precedes the first broadcast; timeout recovery reuses the exact signature and never rebuilds", async () => {
 const f = fixture();
 try {
  f.set({ throwSend: true }); await assert.rejects(f.executor().run("step", f.build), /Broadcast response/);
  const old = new ProofJournal(f.path); assert.equal(old.run.operations.step?.state, "unknown");
  f.set({ landed: true }); const recovered = await f.executor(old).run("step", f.build);
  assert.equal(recovered.state, "reconciled"); assert.deepEqual(f.counts(), { sendCalls: 1, buildCalls: 1 });
  assert.equal((await f.executor(new ProofJournal(f.path)).run("step", f.build)).state, "reconciled");
  assert.deepEqual(f.counts(), { sendCalls: 1, buildCalls: 1 });
  assert.equal(statSync(f.path).mode & 0o777, 0o600);
  const report = old.publicReport(); assert.equal(JSON.stringify(report).includes('"rawTransaction"'), false);
  assert.equal(readFileSync(f.path, "utf8").includes('"secretKey"'), false);
  const { reportSeal, ...body } = report; assert.equal(reportSeal, digest(body));
 } finally { f.cleanup(); }
});
test("absence, expiry and incomplete metadata stay unknown and block every replacement", async () => {
 const f = fixture();
 try {
  await assert.rejects(f.executor().run("step", f.build), /Finalized receipt/);
  f.connection.getBlockHeight = async () => 9999;
  await assert.rejects(f.executor(new ProofJournal(f.path)).run("step", f.build));
  await assert.rejects(f.executor(new ProofJournal(f.path)).run("another-step", f.build), /unresolved/);
  assert.deepEqual(f.counts(), { sendCalls: 1, buildCalls: 1 });
  f.set({ landed: true, metadataMissing: true }); await assert.rejects(f.executor(new ProofJournal(f.path)).run("step", f.build));
  assert.equal(new ProofJournal(f.path).run.operations.step?.state, "unknown");
 } finally { f.cleanup(); }
});
test("a crash during checkpoint write cannot send; a prepared transaction cannot be silently replaced", async () => {
 const f = fixture();
 try {
  const put = f.journal.put.bind(f.journal); f.journal.put = op => { put(op); if (op.state === "prepared") throw new Error("fixture interrupted after fsync"); };
  await assert.rejects(f.executor().run("step", f.build), /interrupted/);
  assert.equal(new ProofJournal(f.path).run.operations.step?.state, "prepared");
  await assert.rejects(f.executor(new ProofJournal(f.path)).run("step", f.build), /investigation/);
  assert.deepEqual(f.counts(), { sendCalls: 0, buildCalls: 1 });
 } finally { f.cleanup(); }
});
test("failed finalized transactions retain fee/rollback evidence and block retry", async () => {
 const f = fixture();
 try {
  f.set({ landed: true, failed: true }); await assert.rejects(f.executor().run("step", f.build), /failed on chain/);
  const j = new ProofJournal(f.path); assert.equal(j.run.operations.step?.state, "failed"); assert.equal(j.run.operations.step?.result?.receipt.feeLamports, "5");
  await assert.rejects(f.executor(j).run("step", f.build)); assert.deepEqual(f.counts(), { sendCalls: 1, buildCalls: 1 });
 } finally { f.cleanup(); }
});
test("independent balance interference and signed-message mismatches never validate", async () => {
 const f = fixture();
 try {
  f.set({ landed: true, wrongBalance: true }); await assert.rejects(f.executor().run("step", f.build), /SOL balances/);
  assert.equal(new ProofJournal(f.path).run.operations.step?.state, "mismatch");
 } finally { f.cleanup(); }
 const other = fixture();
 try {
  other.set({ throwSend: true }); await assert.rejects(other.executor().run("step", other.build));
  const j = new ProofJournal(other.path), op = j.run.operations.step!; op.messageHash = "0".repeat(64); j.put(op);
  await assert.rejects(other.executor(new ProofJournal(other.path)).run("step", other.build), /identity mismatch/);
  assert.deepEqual(other.counts(), { sendCalls: 1, buildCalls: 1 });
 } finally { other.cleanup(); }
});
test("simulation refusal is durable and never broadcasts or rebuilds the rejected attempt", async () => {
 const f = fixture();
 try {
  f.connection.simulateTransaction = async () => ({ context: { slot: 10 }, value: { err: { InstructionError: [0, "fixture"] }, logs: [], accounts: null, returnData: null, unitsConsumed: 1 } });
  await assert.rejects(f.executor().run("step", f.build), PreflightRejected);
  assert.equal(new ProofJournal(f.path).run.operations.step?.state, "preflight_failed");
  await assert.rejects(f.executor(new ProofJournal(f.path)).run("step", f.build), PreflightRejected);
  assert.deepEqual(f.counts(), { sendCalls: 0, buildCalls: 1 });
 } finally { f.cleanup(); }
});
test("journal corruption and duplicate creation are refused", () => {
 const f = fixture();
 try {
  assert.throws(() => new ProofJournal(f.path, f.journal.run), /already exists/);
  const raw = JSON.parse(readFileSync(f.path, "utf8")); raw.context.expiry = 1;
  const { writeFileSync } = requireFs(); writeFileSync(f.path, JSON.stringify(raw));
  assert.throws(() => new ProofJournal(f.path), /checksum/);
 } finally { f.cleanup(); }
});
function requireFs() { return createRequire(import.meta.url)("node:fs") as typeof import("node:fs"); }

test("oversize packets and stale quotes cannot broadcast", async () => {
 const f = fixture();
 try {
  let rejected: PreflightRejected | null = null;
  try { await f.executor().run("step", async () => ({ ...await f.build(), instructions: [new TransactionInstruction({ programId: SystemProgram.programId, keys: Array.from({ length: 45 }, () => ({ pubkey: Keypair.generate().publicKey, isWritable: true, isSigner: false })), data: Buffer.alloc(5) })] })); } catch (error) { if (error instanceof PreflightRejected) rejected = error; else throw error; }
  assert.ok(rejected); assert.ok(rejected.metrics?.packetBytes && rejected.metrics.packetBytes > 1232); assert.equal(f.counts().sendCalls, 0);
 } finally { f.cleanup(); }
 const stale = fixture();
 try {
  await assert.rejects(stale.executor().run("step", async () => ({ ...await stale.build(), quotedAtUnix: Math.floor(Date.now() / 1000) - 10 })), /Quote expired/);
  assert.equal(stale.counts().sendCalls, 0); assert.equal(new ProofJournal(stale.path).run.operations.step?.state, "preflight_failed");
 } finally { stale.cleanup(); }
});

test("exact-message network fees are independently checked against finalized metadata", async () => {
 const f = fixture();
 try {
  f.connection.getFeeForMessage = async () => ({ context: { slot: 10 }, value: 6 }); f.set({ landed: true });
  await assert.rejects(f.executor().run("step", f.build), /network fee differs/);
  assert.equal(new ProofJournal(f.path).run.operations.step?.state, "mismatch");
 } finally { f.cleanup(); }
});
test("self-creator recovery refuses unrelated mismatches and preserves an unresolved checkpoint when evidence is missing", async () => {
 const f = fixture();
 try {
  f.set({ throwSend: true }); await assert.rejects(f.executor().run("step", f.build));
  let journal = new ProofJournal(f.path), op = journal.run.operations.step!;
  op.state = "mismatch"; op.issue = "Unrelated mismatch"; journal.put(op);
  await assert.rejects(f.executor(journal).recoverSelfCreatorMismatch(op), /not an eligible/);
  op.issue = "Vault and fee transfers do not conserve collateral input";
  op.effects = { kind: "swaps", collateralMint: DEVNET_MUSDC_MINT, swaps: [{ wallet: f.signer.publicKey.toBase58(), mint: DEVNET_MUSDC_MINT, inputMicro: "100", minimumMicro: "1", quotedOutputMicro: "1", quotedFeeMicro: "2", vault: "vault", dao: "dao", creator: null }] }; journal.put(op);
  const originalSeal = op.seal; f.set({ landed: true, metadataMissing: true });
  await assert.rejects(f.executor(journal).recoverSelfCreatorMismatch(op), /original mismatch remains locked/);
  journal = new ProofJournal(f.path); assert.equal(journal.run.operations.step?.seal, originalSeal); assert.equal(journal.run.operations.step?.state, "mismatch");
  assert.deepEqual(f.counts(), { sendCalls: 1, buildCalls: 1 });
 } finally { f.cleanup(); }
});
test("reviewed absent claim release verifies sealed bytes, full block coverage and unchanged balances before permitting replacement", async () => {
 const f=fixture(), oldFetch=globalThis.fetch;
 try {
  f.set({throwSend:true}); await assert.rejects(f.executor().run("step",f.build));
  const j=new ProofJournal(f.path), op=j.run.operations.step!;
  delete j.run.operations.step; j.run.id="33c6e617-f055-43e6-aeeb-4a3c82abb62d"; op.id="recovery:claim:builder:1"; op.effects={kind:"claim",wallet:f.signer.publicKey.toBase58(),collateralMint:DEVNET_MUSDC_MINT,yesMint:"yes",noMint:"no",winningSide:"no"}; op.lastValidBlockHeight=250; j.put(op);
  f.connection.getBlockHeight=async()=>251;
  const anchor=VersionedTransaction.deserialize(Buffer.from(op.rawTransaction,"base64")).message.recentBlockhash;
  let omit=false, found=false;
  globalThis.fetch=(async (_url: unknown, options?: RequestInit) => {
   const payload=JSON.parse(String(options?.body));
   const slotRows=Array.from({length:152},(_,i)=>10+i);
   if (!Array.isArray(payload)) return new Response(JSON.stringify({jsonrpc:"2.0",id:1,result:slotRows}));
   const rows=payload.filter((x:{id:number})=>!omit||x.id!==20).map((x:{id:number})=>({id:x.id,result:{blockhash:x.id===10?anchor:`hash${x.id}`,parentSlot:x.id-1,blockHeight:100+x.id-10,signatures:found&&x.id===15?[op.signature]:[]}}));
   return new Response(JSON.stringify(rows));
  }) as typeof fetch;
  const same=async()=>({...structuredClone(op.before),slot:"300"});
  const executor=new ProofExecutor(j,f.connection,{cluster:"devnet",rpcUrl:"http://localhost:8899",programId:PREDICT_PROGRAM_ID,collateralMint:DEVNET_MUSDC_MINT},same,{attempts:1,delay:async()=>{}});
  const changed=async()=>{const result=await same();result.wallets[f.signer.publicKey.toBase58()]!.lamports="1";return result;};
  const changedExecutor=new ProofExecutor(j,f.connection,{cluster:"devnet",rpcUrl:"http://localhost:8899",programId:PREDICT_PROGRAM_ID,collateralMint:DEVNET_MUSDC_MINT},changed,{attempts:1,delay:async()=>{}});
  await assert.rejects(changedExecutor.releaseExpiredAbsentClaim(op),/balances changed/); assert.equal(op.state,"unknown");
  omit=true; await assert.rejects(executor.releaseExpiredAbsentClaim(op),/batch/); assert.equal(op.state,"unknown");
  omit=false; found=true; await assert.rejects(executor.releaseExpiredAbsentClaim(op),/exists/); assert.equal(op.state,"unknown");
  found=false; await executor.releaseExpiredAbsentClaim(op); assert.equal(op.state,"expired_absent"); assert.equal(op.absenceEvidence?.blockCount,152); assert.equal(new ProofJournal(f.path).run.operations[op.id]?.state,"expired_absent");
  assert.equal(f.counts().sendCalls,1);
 } finally {globalThis.fetch=oldFetch; f.cleanup();}
});
