import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { AccountLayout, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { proofQuoteMicro, proofFundingReady, summarizeProofGaps, classifySettlement, QUOTE_MAX_AGE_SECONDS, type ProofEffects, type ProofSwap } from "@paritypilot/domain";
import { assertDevnetSendAllowed, loadNetworkConfig, openReadClient, observeProofBalances, readSettlementSnapshot, quoteSwap, minOutput, DEVNET_GENESIS_HASH, type ProofWatch } from "@paritypilot/protocol";
import { ProofJournal, atomicJson, digest, type ProofRun, type Operation } from "./proof/journal.js";
import { ProofExecutor, ProofBlocked, PreflightRejected } from "./proof/executor.js";
import { nearExpiryWindow, simulationFollowsIntervention } from "./proof/study-window.js";
const { utils } = createRequire(import.meta.url)("@anchor-lang/core") as typeof import("@anchor-lang/core");
const args = process.argv.slice(2);
const integratedBasket = args.includes("--integrated-basket-fixture");
const integratedGroup = { name: "PP short-expiry integrated test", duration: 840 };
const LOCAL = resolve(".local/proof"), RUNS = resolve(LOCAL, "runs");
const CU = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 });
type GroupPlan = { name: string; id: number; markets: [number, number, number]; labels: [string, string, string]; duration: number; liquidityMicro: string; rules: string };
type Identity = { network: { cluster: string; programId: string; collateralMint: string; genesisHash: string }; wallets: { builder: string; trader: string }; groups: { trading: GroupPlan; normal: GroupPlan; cancellation: GroupPlan } };
const emptyEffects = (): ProofEffects => ({ kind: "exact", tokenDeltas: [] });
const freshId = () => randomBytes(6).readUIntBE(0, 6);
function loadKey(path: string) {
  if (!existsSync(path)) throw new Error(`Missing local proof keypair: ${path}. Configure gitignored builder and trader keypairs.`);
  try { return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8")))); }
  catch { throw new Error(`Invalid local proof keypair file: ${path}`); }
}
function runPath(text: string) {
  const path = resolve(text);
  if (!path.startsWith(RUNS + "/") || !path.endsWith(".json")) throw new Error("Run journals must be under .local/proof/runs/");
  return path;
}
function groupPlan(name: string, duration: number, liquidityMicro: string, rules: string): GroupPlan {
  return { name, id: freshId(), markets: [freshId(), freshId(), freshId()], labels: ["Alpha test", "Beta test", "Gamma test"], duration, liquidityMicro, rules };
}
function publicEvidence(journal: ProofJournal) {
  const { reportSeal: _old, ...base } = journal.publicReport();
  const quoteMeasurements = summarizeProofGaps(Object.values(journal.run.operations).filter(op => op.state === "reconciled").flatMap(op => op.result?.measurements.map(m => m.gapPpb) ?? []));
  const body = { ...base, quoteMeasurements, atomicExecutionEnabledInApp: false, quoteAcceptanceThreshold: null, note: "Measured quote gaps are observations, not an application tolerance or permission to enable execution." };
  return { ...body, reportSeal: digest(body) };
}
function report(journal: ProofJournal) {
  const path = `evidence/protocol-proof-${journal.run.id}.json`;
  atomicJson(path, publicEvidence(journal)); return path;
}
async function main() {
  if (args.includes("--help")) {
    console.log("Proof v2 (devnet only): --check [default] | --new | --run .local/proof/runs/<id>.json [--execute [--sell-probe [--quote-study | --near-expiry-study] [--price-change-probe]] | --recover-self-creator | --release-absent-final-attach]. --integrated-basket-fixture can be used with --new or --run <plan> --execute for the app basket proof. --run alone reconciles recorded signatures only; recovery is read-only and narrowly scoped. No faucet, airdrop or SDK send helper is used. No automatic replacement/rebroadcast after ambiguity."); return;
  }
  const valueIndex = args.indexOf("--run"), supplied = valueIndex >= 0 ? args[valueIndex + 1] : undefined;
  const flags = args.filter((_, i) => i !== valueIndex + 1 || valueIndex < 0);
  if (flags.some(f => !["--check", "--new", "--run", "--execute", "--recover-self-creator", "--sell-probe", "--quote-study", "--price-change-probe", "--near-expiry-study", "--near-expiry-only", "--recover-trading", "--release-absent-claim", "--release-absent-final-attach", "--manual-preview-setup", "--claim-api-fixtures", "--integrated-basket-fixture"].includes(f)) || (valueIndex >= 0 && !supplied) || (args.includes("--new") && (supplied || args.includes("--execute"))) || (args.includes("--execute") && !supplied) || (args.includes("--check") && args.length > 1) || (args.includes("--recover-self-creator") && (!supplied || args.includes("--execute") || args.includes("--new"))) || (args.includes("--release-absent-final-attach") && (!supplied || args.includes("--execute") || args.includes("--new"))) || (args.includes("--sell-probe") && (!supplied || !args.includes("--execute") || args.includes("--new"))) || (args.includes("--quote-study") && (!supplied || !args.includes("--execute") || !args.includes("--sell-probe") || args.includes("--near-expiry-study"))) || (["--price-change-probe", "--near-expiry-study", "--near-expiry-only"].some(flag=>args.includes(flag)) && (!supplied || !args.includes("--execute") || !args.includes("--sell-probe")))) throw new Error("Invalid proof command; use --help");
  if (args.includes("--recover-trading") && (!supplied || !args.includes("--execute") || args.some(x => ["--sell-probe", "--quote-study", "--price-change-probe", "--near-expiry-study", "--near-expiry-only"].includes(x)))) throw new Error("Trading recovery requires only --run and --execute --recover-trading");
  if (integratedBasket && !(args.includes("--new") && flags.length === 2 || supplied && args.includes("--execute") && flags.length === 3)) throw new Error("Integrated basket fixture requires --new, or --run with --execute.");
  if (args.includes("--claim-api-fixtures") && !(args.includes("--new") && flags.length === 2 || supplied && args.includes("--execute") && flags.length === 3)) throw new Error("Claim API fixtures require --new, or --run with --execute.");
  if (args.includes("--manual-preview-setup") && (!supplied || !args.includes("--execute") || flags.length !== 3)) throw new Error("Manual preview setup requires only --run and --execute --manual-preview-setup");
  if (args.includes("--release-absent-claim") && (!supplied || args.some(x => ["--execute", "--new", "--recover-self-creator", "--recover-trading"].includes(x)))) throw new Error("Absent-claim release requires --run and signs nothing");
  const network = loadNetworkConfig();
  const { connection, client } = openReadClient(network);
  const genesisHash = await connection.getGenesisHash(); assertDevnetSendAllowed({ ...network, genesisHash });
  if (supplied && !args.includes("--execute")) {
    const journal = new ProofJournal(runPath(supplied));
    const identity = journal.run.identity as unknown as Identity;
    if (digest(identity.network) !== digest({ cluster: network.cluster, programId: network.programId, collateralMint: network.collateralMint, genesisHash })) throw new Error("Proof network identity changed");
    const executor = new ProofExecutor(journal, connection, network);
    try {
      if (args.includes("--release-absent-claim")) {
        const original = journal.run.operations["recovery:claim:builder:1"];
        if (!original) throw new ProofBlocked("Reviewed unknown claim is missing");
        await executor.releaseExpiredAbsentClaim(original);
        console.log("Finalized absence evidence sealed; no transaction signed or sent.");
      } else if (args.includes("--release-absent-final-attach")) {
        const identity = journal.run.identity as unknown as Identity;
        const original = journal.run.operations[`${identity.groups.trading.id}:attach:2`];
        if (!original) throw new ProofBlocked("Unknown third-leg attachment is missing");
        await executor.releaseExpiredAbsentFinalAttach(original);
        console.log("Finalized absence evidence sealed for the third-leg attachment; no transaction signed or sent.");
      } else if (args.includes("--recover-self-creator")) {
        const mismatches = Object.values(journal.run.operations).filter(op => op.state === "mismatch");
        if (mismatches.length !== 1) throw new ProofBlocked("Recovery requires exactly one recorded mismatch");
        const op = await executor.recoverSelfCreatorMismatch(mismatches[0]!);
        console.log(`Reconciled existing finalized self-creator swap ${op.id} ${op.signature}; no transaction signed or sent.`);
      } else for (const op of Object.values(journal.run.operations)) if (["broadcast_intent", "submitted", "unknown"].includes(op.state)) await executor.reconcile(op);
      console.log("Read-only reconciliation complete; no keypair files loaded and no new transaction built.");
    } finally { console.log(`Evidence: ${report(journal)}`); }
    return;
  }
  const builder = loadKey(process.env.BUILDER_KEYPAIR_PATH ?? "builder.keypair.json"), trader = loadKey(process.env.TRADER_KEYPAIR_PATH ?? "trader.keypair.json");
  if (builder.publicKey.equals(trader.publicKey)) throw new Error("Builder and trader must be distinct proof wallets");
  const wallets = { builder: builder.publicKey.toBase58(), trader: trader.publicKey.toBase58() };
  const identityNetwork = { cluster: network.cluster, programId: network.programId, collateralMint: network.collateralMint, genesisHash };
  const funding = async (started = false) => {
    const observed = await observeProofBalances(connection, network, { wallets: Object.values(wallets), mints: [network.collateralMint], tokenAccounts: [], stateAccounts: [] }, "finalized");
    const balances = [builder, trader].map(key => {
      const wallet = key.publicKey.toBase58(), ata = getAssociatedTokenAddressSync(client.collateralMint, key.publicKey).toBase58();
      return { wallet, solLamports: BigInt(observed.wallets[wallet]!.lamports), musdcMicro: observed.accounts[ata] ? BigInt(observed.accounts[ata]!.amount) : null };
    });
    return { balances: balances.map(b => ({ wallet: b.wallet, solLamports: b.solLamports.toString(), musdcMicro: b.musdcMicro?.toString() ?? null })), funded: proofFundingReady(balances, started), slot: observed.slot, started };
  };
  if (!supplied && !args.includes("--new")) {
    const check = { at: new Date().toISOString(), ...identityNetwork, ...await funding(), transactionsSent: 0, atomicExecutionEnabledInApp: false };
    const path = `evidence/proof-funding-check-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    atomicJson(path, check); console.log(JSON.stringify({ ...check, evidence: path })); return;
  }
  let journal: ProofJournal;
  if (args.includes("--new")) {
    const identity: Identity = { network: identityNetwork, wallets, groups: {
      trading: groupPlan(integratedBasket ? integratedGroup.name : "PP controlled test trade", integratedBasket ? integratedGroup.duration : 3600, "80000000", "Controlled test: Alpha is selected by the test operator after expiry. Beta/Gamma lose. No real-world event or independent trading demand is represented."),
      normal: groupPlan("PP short resolve test", 600, "20000000", "Short-expiry controlled settlement test: operator selects Alpha after expiry; Beta/Gamma finalize NO. Exactly one winning YES leg."),
      cancellation: groupPlan("PP short cancel test", 600, "20000000", "Short-expiry controlled cancellation test: operator cancels after expiry; verify actual cancellation sentinel and all three NO finalizations before any claim."),
    } };
    const run: ProofRun = { schema: 2, runner: "checkpointed-proof-v2", id: randomUUID(), identity: identity as unknown as Record<string, unknown>, identitySeal: digest(identity), context: {}, operations: {}, notes: { requiredValidationMatrix: [
      ...(["fresh_outcomes", "existing_outcomes"] as const).map(accountSetup => ({ walletKind: "local_keypair", wallet: wallets.trader, accountSetup, verdict: "not_validated", enabledInApp: false })),
      { walletKind: "local_keypair", wallet: wallets.builder, accountSetup: "existing_outcomes", verdict: "not_validated", enabledInApp: false },
      ...["guest", "phantom"].flatMap(walletKind => ["fresh_outcomes", "existing_outcomes"].map(accountSetup => ({ walletKind, accountSetup, verdict: "not_validated", enabledInApp: false }))),
    ] }, complete: false };
    journal = new ProofJournal(resolve(RUNS, `${run.id}.json`), run);
    console.log(`Created private plan ${journal.path}. Review its controlled-test rules; --run <path> --execute is required to send. No transaction was signed or sent.`); return;
  }
  journal = new ProofJournal(runPath(supplied!));
  const identity = journal.run.identity as unknown as Identity;
  if (digest(identity.network) !== digest(identityNetwork) || digest(identity.wallets) !== digest(wallets)) throw new Error("Proof network/wallet identity changed; refusing this run");
  const trading = identity.groups.trading;
  const isIntegratedPlan = trading.name === integratedGroup.name && trading.duration === integratedGroup.duration;
  if (integratedBasket !== isIntegratedPlan) throw new ProofBlocked("The integrated basket fixture requires its pinned plan and execution flag.");
  const executor = new ProofExecutor(journal, connection, network);
  try {
    // Recovery happens before funding gates and before any new instruction factory.
    for (const op of Object.values(journal.run.operations)) if (["broadcast_intent", "submitted", "unknown"].includes(op.state)) { console.log(`Reconciling ${op.id} ${op.signature}`); await executor.reconcile(op); }
    if (journal.run.complete && !args.includes("--recover-trading")) { console.log(`Run already complete; ${report(journal)}. No new transactions built.`); return; }
    if (!args.includes("--execute")) { console.log(`Read-only reconciliation complete; ${report(journal)}. No new transactions built.`); return; }
    // Other unfinished runs cannot be ignored by starting another journal.
    const { readdirSync } = await import("node:fs");
    for (const name of readdirSync(RUNS).filter(n => n.endsWith(".json"))) {
      const path = resolve(RUNS, name); if (path === journal.path) continue;
      const other = new ProofJournal(path);
      if (Object.values(other.run.operations).some(o => ["prepared", "broadcast_intent", "submitted", "unknown", "failed", "mismatch"].includes(o.state))) throw new ProofBlocked(`Another proof run has an unresolved signed transaction: ${path}`);
    }
    const funds = await funding(Object.values(journal.run.operations).some(o => o.state === "reconciled")); journal.note("funding", funds);
    if (!funds.funded) throw new ProofBlocked("Funding gate: builder needs 1 devnet SOL / 400 mUSDC and trader needs 0.05 devnet SOL / 25 mUSDC. No automatic faucet or transfer is performed.");
    const groupAddress = (p: GroupPlan) => client.groupPda(p.id);
    const markets = (p: GroupPlan) => p.markets.map(id => client.marketPda(id));
    const watch = (p: GroupPlan, extra: string[] = []): ProofWatch => ({ wallets: Object.values(wallets), mints: [network.collateralMint, ...markets(p).flatMap(m => [client.yesMint(m).toBase58(), client.noMint(m).toBase58()])], tokenAccounts: extra, stateAccounts: [groupAddress(p), ...markets(p)].map(String) });
    const run = async (id: string, signer: Keypair, p: GroupPlan, build: () => Promise<{ instructions: TransactionInstruction[]; effects?: ProofEffects; extra?: string[]; extraStates?: string[]; quotedAtUnix?: number }>) => {
      console.log(`Proof step ${id}`);
      return executor.run(id, async () => { const built = await build(); return { signer, instructions: [CU, ...built.instructions], effects: built.effects ?? emptyEffects(), watch: { ...watch(p, built.extra), stateAccounts: [...watch(p, built.extra).stateAccounts, ...(built.extraStates ?? [])] }, quotedAtUnix: built.quotedAtUnix }; });
    };
    const ensure = async (id: string, signer: Keypair, p: GroupPlan, mints: PublicKey[]) => run(id, signer, p, async () => ({ instructions: mints.map(mint => createAssociatedTokenAccountIdempotentInstruction(signer.publicKey, getAssociatedTokenAddressSync(mint, signer.publicKey), signer.publicKey, mint)) }));
    const groupState = async (p: GroupPlan) => {
      const observation = await observeProofBalances(connection, network, watch(p), "finalized");
      const group = observation.states[groupAddress(p).toBase58()];
      if (!group) throw new ProofBlocked("Group state missing after setup");
      const header = client.program.coder.accounts.decode("groupMarket", Buffer.from(group.data, "base64")) as import("@pm-amm/sdk").GroupMarketAccount;
      const expiry = journal.run.context[`expiry:${p.id}`];
      if (!header.authority.equals(builder.publicKey) || header.legCount !== 3 || header.endTs.toString() !== String(expiry) || markets(p).some((market, index) => !header.legs[index]?.equals(market))) throw new ProofBlocked("Created group differs from its pinned plan");
      const legs = markets(p).map(market => {
        const info = observation.states[market.toBase58()]; if (!info) throw new ProofBlocked("Leg state missing");
        const leg = client.program.coder.accounts.decode("market", Buffer.from(info.data, "base64")) as import("@pm-amm/sdk").MarketAccount;
        if (!leg.authority.equals(builder.publicKey) || !leg.group.equals(groupAddress(p)) || !leg.collateralMint.equals(client.collateralMint) || !leg.yesMint.equals(client.yesMint(market)) || !leg.noMint.equals(client.noMint(market)) || leg.endTs.toString() !== String(expiry)) throw new ProofBlocked("Created leg differs from its pinned plan");
        return { market: market.toBase58(), resolved: leg.resolved, winningSide: leg.winningSide };
      });
      const state = { slot: observation.slot, group: groupAddress(p).toBase58(), authority: header.authority.toBase58(), endUnix: header.endTs.toString(), resolved: header.resolved, winningLeg: header.winningLeg, legs };
      journal.note(`state:${p.id}`, state); return state;
    };
    if (args.includes("--recover-trading")) {
      if (journal.run.id !== "33c6e617-f055-43e6-aeeb-4a3c82abb62d" || !journal.run.complete) throw new ProofBlocked("Recovery is restricted to the reviewed completed controlled proof");
      if (journal.run.notes.tradingRecoveryComplete) { console.log("Trading recovery already complete."); return; }
      const p = identity.groups.trading, expiry = journal.run.context[`expiry:${p.id}`];
      if (typeof expiry !== "number" || Math.floor(Date.now()/1000) <= expiry + 8) throw new ProofBlocked("Trading group has not expired");
      const state = await groupState(p);
      if (state.resolved && state.winningLeg !== 0) throw new ProofBlocked("Resolved group does not match its pinned Alpha-wins rule");
      for (const [index, market] of markets(p).entries()) {
        await ensure(`recovery:lp:${index}:atas`, builder, p, [client.yesMint(market), client.noMint(market)]);
        await run(`recovery:lp:${index}`, builder, p, async () => {
          const lp = await client.fetchLpPosition(market, builder.publicKey), marketAccount = await client.fetchMarket(market);
          if (!lp || !marketAccount || !marketAccount.group.equals(groupAddress(p)) || !marketAccount.authority.equals(builder.publicKey) || !marketAccount.collateralMint.equals(client.collateralMint) || !lp.shares.eq(marketAccount.totalLpShares) || !lp.owner.equals(builder.publicKey) || !lp.market.equals(market) || lp.shares.isZero()) throw new ProofBlocked("Expected funded LP position is unavailable");
          const shares = lp.shares.toString(), lpPosition = client.lpPosition(market, builder.publicKey).toBase58();
          return { instructions: [await client.ix.withdrawLiquidity({ signer: builder.publicKey, market, sharesToBurn: BigInt(shares), collateralMint: client.collateralMint })], extraStates: [lpPosition], effects: { kind: "lp_withdrawal", wallet: wallets.builder, yesMint: client.yesMint(market).toBase58(), noMint: client.noMint(market).toBase58(), market: market.toBase58(), lpPosition, shares } };
        });
      }
      await run("recovery:resolution-header", builder, p, async () => ({ instructions: [await client.ix.resolveGroup({ authority: builder.publicKey, group: groupAddress(p), winningLeg: 0 })] }));
      for (const [index, market] of markets(p).entries()) await run(`recovery:finalize:${index}`, builder, p, async () => ({ instructions: [await client.ix.resolveGroupLeg({ group: groupAddress(p), market, legIndex: index })] }));
      const final = await groupState(p);
      if (!final.resolved || final.winningLeg !== 0 || final.legs.some((l, i) => !l.resolved || l.winningSide !== (i === 0 ? 1 : 2))) throw new ProofBlocked("Trading group resolution does not match pinned rules");
      for (const [index, market] of markets(p).entries()) for (const signer of [builder, trader]) {
        let id = `recovery:claim:${signer === builder ? "builder" : "trader"}:${index}`;
        if (id === "recovery:claim:builder:1" && journal.run.operations[id]?.state === "expired_absent") id += ":replacement";
        if (!journal.run.operations[id]) {
          const snapshot = await readSettlementSnapshot({ client, network, group: groupAddress(p), market, wallet: signer.publicKey, legIndex: index as 0 | 1 | 2, claim: { kind: "none" } });
          if (classifySettlement(snapshot, Math.floor(Date.now()/1000), 15).status !== "claim_candidate") continue;
        }
        await run(id, signer, p, async () => {
          const snapshot = await readSettlementSnapshot({ client, network, group: groupAddress(p), market, wallet: signer.publicKey, legIndex: index as 0 | 1 | 2, claim: { kind: "none" } });
          if (classifySettlement(snapshot, Math.floor(Date.now()/1000), 15).status !== "claim_candidate" || snapshot.leg?.winningSide !== (index === 0 ? "yes" : "no")) throw new ProofBlocked("Verified full-wallet recovery claim required");
          return { instructions: [await client.ix.claimWinnings({ signer: signer.publicKey, market, collateralMint: client.collateralMint })], effects: { kind: "claim", wallet: signer.publicKey.toBase58(), collateralMint: network.collateralMint, yesMint: client.yesMint(market).toBase58(), noMint: client.noMint(market).toBase58(), winningSide: snapshot.leg.winningSide } };
        });
      }
      journal.note("tradingRecoveryComplete", { group: groupAddress(p).toBase58(), scope: "all builder LP shares withdrawn; group resolved per pinned rules; eligible builder and trader positions claimed" });
      atomicJson("evidence/protocol-proof.json", publicEvidence(journal));
      console.log("Trading group recovery reconciled."); return;
    }
    const setup = async (p: GroupPlan) => {
      const endTs = journal.context(`expiry:${p.id}`, () => Math.floor(Date.now() / 1000) + p.duration);
      await ensure(`${p.id}:collateral-ata`, builder, p, [client.collateralMint]);
      await run(`${p.id}:group`, builder, p, async () => ({ instructions: [await client.ix.initializeGroupMarket({ authority: builder.publicKey, groupId: p.id, endTs, name: p.name, legCount: 3 })] }));
      for (const [index, market] of markets(p).entries()) {
        await run(`${p.id}:market:${index}`, builder, p, async () => ({ instructions: [await client.ix.initializeMarket({ authority: builder.publicKey, marketId: p.markets[index]!, endTs, name: p.labels[index]!, initialPriceBps: 3333, collateralMint: client.collateralMint })] }));
        await run(`${p.id}:liquidity:${index}`, builder, p, async () => ({ instructions: [await client.ix.depositLiquidity({ signer: builder.publicKey, market, amount: BigInt(p.liquidityMicro), collateralMint: client.collateralMint })], effects: { kind: "exact", tokenDeltas: [{ wallet: wallets.builder, mint: network.collateralMint, amount: `-${p.liquidityMicro}` }] } }));
        const attachId = `${p.id}:attach:${index}`;
        const attachAttemptId = journal.run.operations[attachId]?.state === "expired_absent" ? `${attachId}:replacement:1` : attachId;
        await run(attachAttemptId, builder, p, async () => ({ instructions: [await client.ix.attachLegToGroup({ authority: builder.publicKey, group: groupAddress(p), market, legIndex: index })] }));
      }
      await groupState(p);
    };
    function ixAccount(ix: TransactionInstruction, name: string) {
      const swap = client.program.idl.instructions.find(i => i.name === "swap")!;
      const normalize = (value: string) => value.replaceAll("_", "").toLowerCase();
      const index = swap.accounts.findIndex(a => normalize(a.name) === normalize(name));
      const key = ix.keys[index]?.pubkey; if (index < 0 || !key) throw new Error("Installed swap account layout changed");
      return key.equals(client.programId) ? null : key.toBase58();
    }
    const swapBuild = async (signer: Keypair, market: PublicKey, direction: "usdcToYes" | "usdcToNo", input: number) => {
      const account = await client.fetchMarket(market); if (!account || account.resolved) throw new ProofBlocked("Fresh active market required");
      const quotedAtUnix = Math.floor(Date.now() / 1000), quote = quoteSwap(account, direction, input), floor = minOutput(quote);
      if (!Number.isSafeInteger(floor) || floor <= 0 || !Number.isSafeInteger(input)) throw new ProofBlocked("Invalid quote floor/input");
      const instruction = await client.ix.swap({ signer: signer.publicKey, market, direction, amountIn: input, minOutput: floor, creatorAuthority: account.authority, collateralMint: client.collateralMint });
      const vault = ixAccount(instruction, "vault"), dao = ixAccount(instruction, "daoUsdc"); if (!vault || !dao) throw new Error("Missing swap accounting accounts");
      const effect: ProofSwap = { wallet: signer.publicKey.toBase58(), mint: (direction === "usdcToYes" ? client.yesMint(market) : client.noMint(market)).toBase58(), inputMicro: String(input), minimumMicro: String(floor), quotedOutputMicro: proofQuoteMicro(quote.out), quotedFeeMicro: proofQuoteMicro(quote.fee), vault, dao, creator: ixAccount(instruction, "creatorUsdc") };
      return { instruction, effect, quotedAtUnix };
    };
    const swap = async (id: string, signer: Keypair, p: GroupPlan, index: number, direction: "usdcToYes" | "usdcToNo", input: number) => {
      const market = markets(p)[index]!;
      await ensure(`${id}:atas`, signer, p, [client.collateralMint, client.yesMint(market), client.noMint(market)]);
      return run(id, signer, p, async () => { const built = await swapBuild(signer, market, direction, input); return { instructions: [built.instruction], effects: { kind: "swaps", collateralMint: network.collateralMint, swaps: [built.effect] }, extra: [built.effect.vault, built.effect.dao, ...(built.effect.creator ? [built.effect.creator] : [])], quotedAtUnix: built.quotedAtUnix }; });
    };
    const atomic = async (signer: Keypair, p: GroupPlan, accountSetup: "fresh_outcomes" | "existing_outcomes") => {
      const id = `atomic:${signer.publicKey}:${accountSetup}`, key = `matrix:${id}`;
      if (journal.run.notes[key]) return;
      try {
        const op = await run(id, signer, p, async () => {
          const before = await observeProofBalances(connection, network, watch(p), "confirmed");
          const mints = markets(p).flatMap(m => [client.yesMint(m), client.noMint(m)]);
          const atas = mints.map(m => getAssociatedTokenAddressSync(m, signer.publicKey));
          const exists = atas.map(a => before.accounts[a.toBase58()] !== null);
          if (accountSetup === "fresh_outcomes" && mints.some(m => before.wallets[signer.publicKey.toBase58()]!.tokens[m.toBase58()] !== "0")) throw new ProofBlocked("Fresh-outcome measurement already has wallet holdings");
          if (accountSetup === "fresh_outcomes" ? exists.some(Boolean) : exists.some(v => !v)) throw new ProofBlocked("Measured account setup does not match the matrix cell");
          const built = await Promise.all(markets(p).map(m => swapBuild(signer, m, "usdcToNo", 1_000_000)));
          return { instructions: [...(accountSetup === "fresh_outcomes" ? mints.map((m, i) => createAssociatedTokenAccountIdempotentInstruction(signer.publicKey, atas[i]!, signer.publicKey, m)) : []), ...built.map(b => b.instruction)], effects: { kind: "swaps", collateralMint: network.collateralMint, swaps: built.map(b => b.effect) }, extra: built.flatMap(b => [b.effect.vault, b.effect.dao, ...(b.effect.creator ? [b.effect.creator] : [])]), quotedAtUnix: Math.min(...built.map(b => b.quotedAtUnix)) };
        });
        journal.note(key, { walletKind: "local_keypair", wallet: signer.publicKey.toBase58(), accountSetup, format: "legacy", verdict: "validated", operation: op.id, signature: op.signature, packetBytes: op.packetBytes, accountCount: op.accountCount, unitsConsumed: op.simulation?.units, enabledInApp: false });
      } catch (error) {
        if (!(error instanceof PreflightRejected)) throw error;
        journal.note(key, { walletKind: "local_keypair", wallet: signer.publicKey.toBase58(), accountSetup, format: "legacy", verdict: "not_validated", reason: error.message, metrics: error.metrics ?? null, enabledInApp: false });
      }
    };
    for (const kind of ["guest", "phantom"]) for (const accountSetup of ["fresh_outcomes", "existing_outcomes"]) journal.note(`matrix:${kind}:${accountSetup}`, { walletKind: kind, accountSetup, format: "legacy", verdict: "not_validated", reason: "Requires a real named wallet/provider transaction measurement; CLI keypairs do not satisfy it", enabledInApp: false });
    const finalize = async (p: GroupPlan, cancel: boolean) => {
      const expiry = journal.run.context[`expiry:${p.id}`] as number;
      if (Math.floor(Date.now() / 1000) <= expiry + 8) { journal.note("waitingUntilUnix", expiry + 9); throw new ProofBlocked(`Expiry not reached. Resume this run after ${new Date((expiry + 9) * 1000).toISOString()}; no blocking wait or new group was created.`); }
      await run(`${p.id}:resolution-header`, builder, p, async () => ({ instructions: [cancel ? await client.ix.cancelGroupMarket({ authority: builder.publicKey, group: groupAddress(p) }) : await client.ix.resolveGroup({ authority: builder.publicKey, group: groupAddress(p), winningLeg: 0 })] }));
      for (const [index, market] of markets(p).entries()) await run(`${p.id}:finalize:${index}`, builder, p, async () => ({ instructions: [await client.ix.resolveGroupLeg({ group: groupAddress(p), market, legIndex: index })] }));
      const state = await groupState(p);
      if (!state.resolved || state.winningLeg !== (cancel ? 255 : 0) || state.legs.some((l, i) => !l.resolved || l.winningSide !== (cancel || i !== 0 ? 2 : 1))) throw new ProofBlocked("Group/leg resolution is not independently verified");
      return state;
    };
    if (args.includes("--claim-api-fixtures")) {
      const fixtures = [
        { group: identity.groups.normal, cancel: false, legIndex: 1 },
        { group: identity.groups.cancellation, cancel: true, legIndex: 0 },
      ];
      for (const fixture of fixtures) {
        const { group, legIndex } = fixture;
        await setup(group);
        await swap(`claim-api:${group.id}:yes`, trader, group, legIndex, "usdcToYes", 1_000_000);
        await swap(`claim-api:${group.id}:no`, trader, group, legIndex, "usdcToNo", 2_000_000);
      }
      const readyAt = Math.max(...fixtures.map(({ group }) => Number(journal.run.context[`expiry:${group.id}`]))) + 9;
      if (Math.floor(Date.now() / 1000) < readyAt) {
        journal.note("waitingUntilUnix", readyAt);
        console.log(`Claim fixtures funded. Resume after ${new Date(readyAt * 1000).toISOString()}.`);
        return;
      }
      const resolved = [];
      for (const { group, cancel, legIndex } of fixtures) resolved.push({ ...await finalize(group, cancel), legIndex, cancelled: cancel });
      delete journal.run.notes.waitingUntilUnix;
      journal.note("claimApiFixtures", resolved);
      console.log("Claim fixtures finalized. Trader holdings are ready for app claims.");
      return;
    }
    if (integratedBasket) {
      await setup(trading);
      await swap("integrated-basket:price-distortion", trader, trading, 0, "usdcToYes", 25_000_000);
      const state = await groupState(trading);
      const readyAt = Number(state.endUnix) + 9;
      journal.note("integratedBasketFixture", { ...state, rules: trading.rules });
      if (Math.floor(Date.now() / 1000) < readyAt) {
        journal.note("waitingUntilUnix", readyAt);
        console.log(`Integrated fixture ${state.group} ready for app trading. Resume finalization after ${new Date(readyAt * 1000).toISOString()}.`);
        return;
      }
      journal.note("integratedBasketFixture", { ...await finalize(trading, false), rules: trading.rules });
      delete journal.run.notes.waitingUntilUnix;
      console.log("Integrated fixture finalized. Use the app API for trader claims.");
      return;
    }
    if (args.includes("--manual-preview-setup")) {
      await setup(trading);
      await swap("manual-preview:price-distortion", trader, trading, 0, "usdcToYes", 25_000_000);
      const state = await groupState(trading);
      journal.note("manualPreviewGroup", { ...state, rules: trading.rules });
      console.log(`Controlled manual preview group: ${state.group}`);
      return;
    }
    if (!args.includes("--near-expiry-only")) {
    await setup(trading);
    await swap("creator-price-distortion", builder, trading, 0, "usdcToYes", 25_000_000);
    await atomic(trader, trading, "fresh_outcomes");
    for (const index of [0, 1, 2]) await swap(`individual-no:${index}`, trader, trading, index, "usdcToNo", 5_000_000);
    await atomic(trader, trading, "existing_outcomes");
    for (const [index, market] of markets(trading).entries()) await ensure(`builder-atomic-atas:${index}`, builder, trading, [client.yesMint(market), client.noMint(market)]);
    await atomic(builder, trading, "existing_outcomes");
    if (args.includes("--sell-probe")) {
      // Explicit test-only extension: acquire a small YES position and sell a
      // bounded quantity of each outcome on the controlled trading group.
      await swap("quote-probe:buy-yes", trader, trading, 0, "usdcToYes", 1_000_000);
      for (const direction of ["yesToUsdc", "noToUsdc"] as const) {
        const market=markets(trading)[0]!;
        await run(`quote-probe:${direction}`, trader, trading, async () => {
          const account=await client.fetchMarket(market); if(!account || account.resolved || !account.authority.equals(builder.publicKey)) throw new ProofBlocked("Expected active, builder-controlled test market");
          const input=1_000_000,quotedAtUnix=Math.floor(Date.now()/1000),quote=quoteSwap(account,direction,input,quotedAtUnix),floor=minOutput(quote);
          if(!Number.isSafeInteger(floor)||floor<=0)throw new ProofBlocked("Invalid sell quote floor");
          const instruction=await client.ix.swap({signer:trader.publicKey,market,direction,amountIn:input,minOutput:floor,creatorAuthority:account.authority,collateralMint:client.collateralMint});
          const vault=ixAccount(instruction,"vault"),dao=ixAccount(instruction,"daoUsdc"),creator=ixAccount(instruction,"creatorUsdc");
          if(!vault||!dao||!creator)throw new ProofBlocked("Sell probe needs distinct external fee accounts");
          return {instructions:[instruction],quotedAtUnix,extra:[vault,dao,creator],effects:{kind:"sale",wallet:wallets.trader,outcomeMint:(direction==="yesToUsdc"?client.yesMint(market):client.noMint(market)).toBase58(),collateralMint:network.collateralMint,inputMicro:String(input),minimumMicro:String(floor),quotedOutputMicro:proofQuoteMicro(quote.out),vault,dao,creator}};
        });
      }
      journal.note("quoteSellProbe",{complete:true,market:markets(trading)[0]!.toBase58(),directions:["yesToUsdc","noToUsdc"]});
    }
    if (args.includes("--price-change-probe") && !journal.run.notes["priceChangeProbe:result"]) {
      const market=markets(trading)[0]!, yes=client.yesMint(market), ata=getAssociatedTokenAddressSync(yes,trader.publicKey);
      const captureKey="priceChangeProbe:capture";
      if (!journal.run.notes[captureKey]) {
        const snapshot=await connection.getMultipleAccountsInfoAndContext([market,ata],{commitment:"confirmed"}), [marketInfo,tokenInfo]=snapshot.value;
        if(!marketInfo || !marketInfo.owner.equals(client.programId) || !tokenInfo || !tokenInfo.owner.equals(TOKEN_PROGRAM_ID) || tokenInfo.data.length!==AccountLayout.span)throw new ProofBlocked("Original quote accounts unavailable");
        const account=client.program.coder.accounts.decode("market",marketInfo.data) as import("@pm-amm/sdk").MarketAccount,token=AccountLayout.decode(tokenInfo.data);
        if(!account.group.equals(groupAddress(trading)) || !account.authority.equals(builder.publicKey) || !account.collateralMint.equals(client.collateralMint) || account.resolved || !token.owner.equals(trader.publicKey) || !token.mint.equals(yes) || token.state!==1)throw new ProofBlocked("Original quote account identity mismatch");
        const quoteAt=Math.floor(Date.now()/1000), amount=1_000_000, q=quoteSwap(account,"usdcToYes",amount,quoteAt),floor=minOutput(q);
        if(!Number.isSafeInteger(q.out)||q.out<=0||!Number.isSafeInteger(floor)||floor<=0||account.endTs.toNumber()<=quoteAt+60)throw new ProofBlocked("Original quote invalid or too close to expiry");
        journal.note(captureKey,{market:market.toBase58(),slot:snapshot.context.slot,quoteUnix:quoteAt,inputMicro:String(amount),quoteMicro:String(q.out),minimumMicro:String(floor),marketHash:createHash("sha256").update(marketInfo.data).digest("hex"),preOutcome:token.amount.toString()});
      }
      const capture=journal.run.notes[captureKey] as {market:string;slot:number;quoteUnix:number;inputMicro:string;quoteMicro:string;minimumMicro:string;marketHash:string;preOutcome:string};
      if(capture.market!==market.toBase58()||capture.inputMicro!=="1000000"||!/^\d+$/.test(capture.quoteMicro)||!/^\d+$/.test(capture.minimumMicro)||!Number.isSafeInteger(capture.slot)||!Number.isSafeInteger(capture.quoteUnix))throw new ProofBlocked("Stored original quote is invalid");
      const intervening=await swap("price-change-probe:intervening",builder,trading,0,"usdcToYes",5_000_000);
      const post=await connection.getMultipleAccountsInfoAndContext([market,ata],{commitment:"finalized",minContextSlot:Number(intervening.result!.receipt.slot)}),[afterMarket,afterToken]=post.value;
      if(!afterMarket||!afterMarket.owner.equals(client.programId)||!afterToken||!afterToken.owner.equals(TOKEN_PROGRAM_ID)||afterToken.data.length!==AccountLayout.span)throw new ProofBlocked("Post-intervention accounts unavailable");
      const afterHash=createHash("sha256").update(afterMarket.data).digest("hex"),token=AccountLayout.decode(afterToken.data);
      if(afterHash===capture.marketHash||!token.owner.equals(trader.publicKey)||!token.mint.equals(yes)||token.amount.toString()!==capture.preOutcome)throw new ProofBlocked("Intervening trade or trader account cannot be independently verified");
      const instruction=await client.ix.swap({signer:trader.publicKey,market,direction:"usdcToYes",amountIn:BigInt(capture.inputMicro),minOutput:BigInt(capture.minimumMicro),creatorAuthority:builder.publicKey,collateralMint:client.collateralMint});
      const latest=await connection.getLatestBlockhash({commitment:"confirmed",minContextSlot:post.context.slot});
      const tx=new Transaction({feePayer:trader.publicKey,recentBlockhash:latest.blockhash}).add(CU,instruction),unsigned=new VersionedTransaction(tx.compileMessage());
      const simulation=await connection.simulateTransaction(unsigned,{sigVerify:false,replaceRecentBlockhash:false,commitment:"confirmed",minContextSlot:post.context.slot,accounts:{encoding:"base64",addresses:[ata.toBase58()]}});
      if(!simulationFollowsIntervention(simulation.context.slot,post.context.slot))throw new ProofBlocked("Original-quote simulation predates the intervening trade");
      const measuredAt=Math.floor(Date.now()/1000),age=measuredAt-capture.quoteUnix;
      let simulatedOutputMicro:string|null=null;
      if(!simulation.value.err){const row=simulation.value.accounts?.[0];if(!row||row.owner!==TOKEN_PROGRAM_ID.toBase58()||!Array.isArray(row.data)||row.data[1]!=="base64")throw new ProofBlocked("Simulated outcome account missing");const bytes=Buffer.from(row.data[0],"base64");if(bytes.length!==AccountLayout.span)throw new ProofBlocked("Invalid simulated outcome account");const result=AccountLayout.decode(bytes);if(!result.owner.equals(trader.publicKey)||!result.mint.equals(yes)||result.state!==1||result.amount<token.amount)throw new ProofBlocked("Invalid simulated outcome balance");simulatedOutputMicro=(result.amount-token.amount).toString();if(BigInt(simulatedOutputMicro)<BigInt(capture.minimumMicro))throw new ProofBlocked("Simulation violated its minimum");}
      journal.note("priceChangeProbe:result",{interveningOperation:intervening.id,interveningSignature:intervening.signature,postSlot:post.context.slot,postMarketHash:afterHash,simulationSlot:simulation.context.slot,simulationError:simulation.value.err,simulatedOutputMicro,quoteAgeSeconds:age,freshnessValid:age>=0&&age<=QUOTE_MAX_AGE_SECONDS,originalTransactionSigned:false,originalTransactionSent:false,note:"A real finalized intervening trade preceded an unsigned simulation. The original transaction was not broadcast; this is not a true concurrent transaction."});
      console.log("Recorded real intervening trade and protected unsigned original-quote simulation; no stale trader transaction sent.");
    }
    }
    const settle = async (p: GroupPlan, cancel: boolean) => {
      await finalize(p, cancel);
      for (const index of cancel ? [0, 1, 2] : [1]) {
        const market = markets(p)[index]!;
        await run(`${p.id}:claim:${index}`, builder, p, async () => {
          const snapshot = await readSettlementSnapshot({ client, network, group: groupAddress(p), market, wallet: builder.publicKey, legIndex: index as 0 | 1 | 2, claim: { kind: "none" } });
          if (classifySettlement(snapshot, Math.floor(Date.now() / 1000), 15).status !== "claim_candidate" || !snapshot.leg?.winningSide) throw new ProofBlocked("Verified full-wallet claim candidate required");
          return { instructions: [await client.ix.claimWinnings({ signer: builder.publicKey, market, collateralMint: client.collateralMint })], effects: { kind: "claim", wallet: wallets.builder, collateralMint: network.collateralMint, yesMint: client.yesMint(market).toBase58(), noMint: client.noMint(market).toBase58(), winningSide: snapshot.leg.winningSide } };
        });
      }
    };
    if (!args.includes("--near-expiry-only")) {
    const normal = identity.groups.normal;
    await setup(normal); await swap("normal-short-yes", builder, normal, 1, "usdcToYes", 2_000_000); await swap("normal-short-no", builder, normal, 1, "usdcToNo", 2_000_000); await settle(normal, false);
    if (args.includes("--quote-study")) {
      journal.note("quoteStudy", {complete:true,scope:"controlled buys, sells, and normal settlement; cancellation not run"});
      console.log("Quote study complete; full lifecycle remains incomplete because cancellation was not run.");
      return;
    }
    }
    const cancellation = identity.groups.cancellation;
    await setup(cancellation);
    for (const index of [0, 1, 2]) await swap(`cancel-short-no:${index}`, builder, cancellation, index, "usdcToNo", 1_000_000);
    await swap("cancel-short-yes", builder, cancellation, 0, "usdcToYes", 1_000_000);
    if(args.includes("--near-expiry-study")) {
      const expiry=journal.run.context[`expiry:${cancellation.id}`] as number, probeId="near-expiry-probe:trader-no";
      if(!journal.run.operations[probeId]) {
        const current=Math.floor(Date.now()/1000),windowStart=expiry-45,window=nearExpiryWindow(current,expiry);
        if(window==="wait"){journal.note("nearExpiryResumeUnix",windowStart);throw new ProofBlocked(`Near-expiry probe not yet due. Resume this run after ${new Date(windowStart*1000).toISOString()}.`);}
        if(window==="missed")throw new ProofBlocked("Near-expiry window missed; refusing to create a late trade");
      }
      await swap(probeId,trader,cancellation,0,"usdcToNo",1_000_000);
    }
    await settle(cancellation, true);
    if(args.includes("--near-expiry-study")) {
      const market=markets(cancellation)[0]!;
      await run("near-expiry-probe:trader-claim",trader,cancellation,async()=>{
        const snapshot=await readSettlementSnapshot({client,network,group:groupAddress(cancellation),market,wallet:trader.publicKey,legIndex:0,claim:{kind:"none"}});
        if(classifySettlement(snapshot,Math.floor(Date.now()/1000),15).status!=="claim_candidate"||snapshot.leg?.winningSide!=="no")throw new ProofBlocked("Verified cancelled NO claim candidate required");
        return {instructions:[await client.ix.claimWinnings({signer:trader.publicKey,market,collateralMint:client.collateralMint})],effects:{kind:"claim",wallet:wallets.trader,collateralMint:network.collateralMint,yesMint:client.yesMint(market).toBase58(),noMint:client.noMint(market).toBase58(),winningSide:"no"}};
      });
      journal.note("nearExpiryProbe",{complete:true,operation:"near-expiry-probe:trader-no",claim:"near-expiry-probe:trader-claim"});
    }
    if(args.includes("--near-expiry-only")) {
      delete journal.run.notes.waitingUntilUnix; delete journal.run.notes.nearExpiryResumeUnix;
      journal.note("nearExpiryOnlyStudy",{complete:true,scope:"controlled near-expiry trade, cancellation and claims; trading and normal scenarios not run"});
      console.log("Near-expiry study complete; full proof remains incomplete because the other scenarios were not run.");
      return;
    }
    journal.run.complete = true; delete journal.run.notes.waitingUntilUnix; delete journal.run.notes.nearExpiryResumeUnix;
    if (journal.run.notes.quoteStudy) journal.note("quoteStudyLifecycle", {cancellationSubsequentlyCompleted:true});
    journal.save();
    const publicPath = report(journal); atomicJson("evidence/protocol-proof.json", publicEvidence(journal));
    console.log(`Full proof run completed: ${publicPath}. No application execution mode was enabled.`);
  } finally { console.log(`Checkpoint/evidence: ${journal.path} / ${report(journal)}`); }
}
// OS flock is released on crashes; all CLI modes share it, including custom run paths.
if (args.includes("--help")) main().catch(fail);
else if (process.env.PARITYPILOT_PROOF_LOCKED !== "1") {
  mkdirSync(LOCAL, { recursive: true, mode: 0o700 });
  const result = spawnSync("flock", ["-n", resolve(LOCAL, "runner.lock"), process.execPath, "--import", "tsx", fileURLToPath(import.meta.url), ...args], { stdio: "inherit", env: { ...process.env, PARITYPILOT_PROOF_LOCKED: "1" } });
  if (result.error) console.error("Proof runner requires the OS flock command; no execution occurred.");
  process.exitCode = result.status ?? 1;
} else main().catch(fail);
function fail(error: unknown) { console.error(error instanceof Error ? error.message : "Proof run stopped"); process.exitCode = 1; }
