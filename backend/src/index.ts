import { PublicKey } from "@solana/web3.js";
import { TrackedMarketAlerts } from "./notifications/alerts.js";
import { AlertPreferences, alertPreferenceRoutes } from "./notifications/preferences.js";
import { ScannerQuotes } from "./catalog/scanner-quotes.js";
import { SizeAnalysisService } from "./catalog/size-analysis.js";
import { MarketIntelligence } from "./intelligence/history.js";
import { IntelligenceAnalytics } from "./intelligence/analytics.js";
import { createServer } from "node:http";
import { PrismaClient } from "@prisma/client";
import { assertDevnetSendAllowed, DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID, loadNetworkConfig, openReadClient, readLpPosition } from "@paritypilot/protocol";
import { isOperator, operatorAllowlist } from "./operators.js";
import { OperatorAuth, PrismaChallengeStore, validAudience } from "./operator-auth/auth.js";
import { readDevnetCatalog } from "./catalog/chain.js";
import { PrismaCatalogStore } from "./catalog/prisma-store.js";
import { CatalogRequestError, CatalogService } from "./catalog/service.js";
import { MemoryCatalogStore } from "./catalog/store.js";
import { WalletReadAuth } from "./wallet-auth/auth.js";
import { walletRoutes } from "./wallet-auth/http.js";
import { WalletPortfolioService } from "./portfolio/backfill.js";
import { BasketTrackingService } from "./execution/tracking.js";
import { HostedPolicy } from "./execution/hosted-policy.js";
import { LocalManualSend } from "./execution/local-send.js";
import { basketRoutes } from "./execution/http.js";
import { SettlementWatch } from "./settlement/watch.js";
import { WalletSettlementService } from "./settlement/service.js";
import { LocalClaims } from "./settlement/claims.js";
import { claimRoutes } from "./settlement/claim-http.js";
import { settlementRoutes } from "./settlement/http.js";
import { WalletLpDirectory } from "./portfolio/lp-discovery.js";
import { WalletPositionOverview } from "./portfolio/positions.js";
import { readWalletActivity } from "./portfolio/activity.js";
import { WalletMarketDirectory } from "./portfolio/discovery.js";
import { WalletExitEstimates } from "./portfolio/exits.js";
import { WalletNotifications } from "./notifications/service.js";
import { notificationRoutes } from "./notifications/http.js";
import { catalogReadiness, OperatorReadiness } from "./operations/service.js";
import { createCatalogHandler } from "./server.js";

const network = loadNetworkConfig();
const port = Number(process.env.PORT ?? 4000);
const usePostgres = process.env.CATALOG_STORE === "postgres";
const db = usePostgres ? new PrismaClient() : null;
const service = new CatalogService(db ? new PrismaCatalogStore(db) : new MemoryCatalogStore(), { programId: network.programId, collateralMint: network.collateralMint }, usePostgres ? "postgres" : "memory");
const audience = process.env.OPERATOR_AUTH_AUDIENCE ?? "";
const auth = db && process.env.DATABASE_URL && validAudience(audience) && operatorAllowlist().size > 0 && network.cluster === "devnet" && network.programId === PREDICT_PROGRAM_ID && network.collateralMint === DEVNET_MUSDC_MINT
  ? new OperatorAuth(new PrismaChallengeStore(db), audience, (key) => isOperator(key))
  : null;

const sizing = new SizeAnalysisService(service, network);
const scannerQuotes = new ScannerQuotes();
const intelligence = db ? new MarketIntelligence(db, service, network) : null;
const alerts = db ? new TrackedMarketAlerts(db,service) : null;
const analytics = db && intelligence ? new IntelligenceAnalytics(db, service, network, intelligence) : null;

const secondaryInFlight = new Map<string, Promise<unknown>>();
const scheduledTasks: NodeJS.Timeout[] = [];
let stopping = false;
function queueSecondary(name: string, task: () => Promise<unknown>) {
  if (stopping || secondaryInFlight.has(name)) return;
  const running = task().catch(() => {
    process.stderr.write(`catalog_${name}_failed\n`);
  }).finally(() => secondaryInFlight.delete(name));
  secondaryInFlight.set(name, running);
}

let discoveredAt = 0;
let refreshInFlight: Promise<void> | null = null;
async function refresh(): Promise<void> {
  if (stopping) return;
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = performRefresh();
  try { await refreshInFlight; } finally { refreshInFlight = null; }
}

async function performRefresh(): Promise<void> {
  try {
    const started = Math.floor(Date.now() / 1000);
    const discovery = started - discoveredAt >= 60;
    if (discovery) discoveredAt = started;
    const approved = discovery ? undefined : (await service.list()).filter(record =>
      record.approvalStatus === "approved" && record.startUnix <= started && record.endUnix > started &&
      record.observation?.resolved === false
    ).map(record => record.groupAddress);
    if (approved?.length === 0 && service.health.tradingSuspended) return;
    const result = await readDevnetCatalog(network, approved);
    const publishedAt = Math.floor(Date.now() / 1000);
    if (result.chainHalted) {
      scannerQuotes.replace([]);
      service.noteAttempt(publishedAt, true, result.reason);
      return;
    }

    await scannerQuotes.publish(service, result, publishedAt, discovery);
    service.noteAttempt(Math.floor(Date.now() / 1000), false, null);
    if (intelligence) queueSecondary("history", () => intelligence.capture(result.groups.map(group => group.observedAtUnix), result.rows));
    if (alerts) queueSecondary("alerts", () => alerts.run(Math.floor(Date.now() / 1000)));
  } catch {
    scannerQuotes.replace([]);
    service.noteAttempt(Math.floor(Date.now() / 1000), true, "catalog_persistence_failed");
  }
}

const walletAudience = process.env.WALLET_AUTH_AUDIENCE ?? "";
const localGap = process.env.LOCAL_MANUAL_MAX_QUOTE_GAP_PPB;
const localClaims = process.env.LOCAL_DEVNET_CLAIMS === "1";
const hostedExecution = process.env.HOSTED_DEVNET_EXECUTION === "1";
const localExecution = localGap !== undefined || localClaims;
const publicPreview = process.env.PUBLIC_READ_ONLY_PREVIEW === "1";
const frontendOrigin = process.env.FRONTEND_ORIGIN;
if (publicPreview && (hostedExecution || localExecution || !db || process.env.CATALOG_REFRESH !== "1" ||
    !frontendOrigin || !frontendOrigin.startsWith("https://") || !validAudience(frontendOrigin))) {
  throw new Error("Public preview requires HTTPS frontend origin, Postgres, catalog refresh, and disabled senders.");
}
if (localExecution) {
  const database = new URL(process.env.DATABASE_URL ?? "");
  if (!db || (localGap !== undefined && (!/^\d{1,8}$/.test(localGap) || BigInt(localGap) > 10_000_000n)) || database.protocol !== "postgresql:" ||
      !["localhost", "127.0.0.1", "[::1]"].includes(database.hostname) || database.searchParams.has("host")) {
    throw new Error("Local execution requires loopback Postgres and a valid manual gap bound if configured.");
  }
}
const hostedModes = {
  buy: process.env.HOSTED_DEVNET_BUYS === "1",
  reduce: process.env.HOSTED_DEVNET_RECOVERY === "1",
  claim: process.env.HOSTED_DEVNET_CLAIMS === "1",
};
const controlledGroup = process.env.HOSTED_DEVNET_GROUP || undefined;
if ((publicPreview || hostedExecution) && controlledGroup && new PublicKey(controlledGroup).toBase58() !== controlledGroup) {
  throw new Error("The current controlled market must use a canonical address.");
}
let hostedPolicy: HostedPolicy | undefined;
if (hostedExecution) {
  const group = controlledGroup;
  if (!db || localExecution || process.env.CATALOG_REFRESH !== "1" ||
      !frontendOrigin?.startsWith("https://") || !validAudience(frontendOrigin) ||
      !walletAudience.startsWith("https://") || !validAudience(walletAudience) ||
      !group) {
    throw new Error("Hosted Devnet execution requires HTTPS origins, a single market, Postgres and catalog refresh.");
  }
  assertDevnetSendAllowed({ ...network, genesisHash: await openReadClient(network, 5_000).connection.getGenesisHash() });
  hostedPolicy = new HostedPolicy(db, service, group, hostedModes);
}
const publicRoutes = publicPreview || hostedExecution;
const portfolio = db ? new WalletPortfolioService(db, network) : null;
const walletAuthConfigured = validAudience(walletAudience) && network.cluster === "devnet" &&
  network.programId === PREDICT_PROGRAM_ID && network.collateralMint === DEVNET_MUSDC_MINT;
const settlementService = db && walletAuthConfigured
  ? new WalletSettlementService(db, network, undefined, undefined, localClaims || !!hostedPolicy && hostedModes.claim) : null;
const walletRoute = db && portfolio && settlementService
  ? (() => {
    const directory = new WalletMarketDirectory(db, service, network);
    const exits = new WalletExitEstimates(db, network);
    const lpDirectory = publicRoutes ? null : new WalletLpDirectory(service, network);
    const positions = new WalletPositionOverview(db, directory, network);
    const walletUsage = new Map<string, { count: number; reset: number }>();
    const limitVerifiedWallet = publicRoutes ? (wallet: string) => {
      const now = Date.now();
      for (const [key, entry] of walletUsage) if (entry.reset <= now) walletUsage.delete(key);
      const entry = walletUsage.get(wallet) ?? { count: 0, reset: now + 60_000 };
      if (entry.count >= 20 || (!walletUsage.has(wallet) && walletUsage.size >= 2000)) {
        throw new CatalogRequestError("Too many wallet operations. Retry shortly.", 429);
      }
      entry.count++;
      walletUsage.set(wallet, entry);
    } : undefined;
    const portfolioRoutes = walletRoutes(new WalletReadAuth(db, walletAudience, undefined, "portfolio", limitVerifiedWallet), (wallet, market, mode) => portfolio.readBatch(wallet, market, mode), {
      discover: (wallet, cursor) => directory.discover(wallet, cursor),
      exit: (wallet, market, mint) => exits.read(wallet, market, mint),
      ...(lpDirectory ? {
        lp: (wallet: string, market: string) => readLpPosition(openReadClient(network).client, network, new PublicKey(wallet), new PublicKey(market)),
        lpDiscover: (wallet: string, cursor?: string) => lpDirectory.discover(wallet, cursor),
      } : {}),
      positions: (wallet, marketCursor, basketCursor) => positions.read(wallet, marketCursor, basketCursor),
      activity: (wallet, cursor) => readWalletActivity(db, network.collateralMint, wallet, cursor),
    });
    const alertSettings = alertPreferenceRoutes(new WalletReadAuth(db, walletAudience, undefined, "alert-settings", limitVerifiedWallet),new AlertPreferences(db));
    const notifications = notificationRoutes(new WalletReadAuth(db, walletAudience, undefined, "notifications", limitVerifiedWallet), new WalletNotifications(db));
    const tracking = new BasketTrackingService(db, service, network);
    const localSend = hostedPolicy ? new LocalManualSend(tracking, network, 10_000_000n, hostedPolicy)
      : localGap === undefined ? undefined : new LocalManualSend(tracking, network, BigInt(localGap));
    const trackingRoutes = basketRoutes(new WalletReadAuth(db, walletAudience, undefined, "baskets", limitVerifiedWallet), tracking, localSend);
    const settlement = settlementRoutes(new WalletReadAuth(db, walletAudience, undefined, "settlement", limitVerifiedWallet), settlementService);
    const claims = claimRoutes(new WalletReadAuth(db, walletAudience, undefined, "claims", limitVerifiedWallet), new LocalClaims(db, network, localClaims || !!hostedPolicy && hostedModes.claim, hostedPolicy));
    return (path: string, body: unknown, bytes: Uint8Array, headers: import("node:http").IncomingHttpHeaders) => path.startsWith("/wallet/claims")
      ? claims(path, body, bytes, headers)
      : path.startsWith("/wallet/alert-settings") ? alertSettings(path, body, bytes, headers) : path.startsWith("/wallet/notifications") ? notifications(path, body, bytes, headers) : path.startsWith("/wallet/settlement") ? settlement(path, body, bytes, headers) : path.startsWith("/wallet/baskets") ? trackingRoutes(path, body, bytes, headers) : portfolioRoutes(path, body, bytes, headers);
  })() : undefined;
const operations = db ? new OperatorReadiness(db, service, network, { operator: auth !== null, wallet: walletRoute !== undefined }) : undefined;
const server = createServer(createCatalogHandler({ service, publicPreview: publicRoutes, frontendOrigin, controlledGroupAddress: publicRoutes ? controlledGroup : undefined, trustedLocalProxy: publicRoutes && process.env.TRUST_LOCAL_PROXY === "1", marketAvailability: hostedPolicy && (group => hostedPolicy!.availability(group)), readiness: () => catalogReadiness(db, service, Math.floor(Date.now() / 1000)), capabilities: { manualTrade: walletRoute !== undefined && (localGap !== undefined || !!hostedPolicy && hostedModes.buy), claims: walletRoute !== undefined && (localClaims || !!hostedPolicy && hostedModes.claim), atomic: false }, cluster: network.cluster, auth, isOperator, refresh, walletRoute, operations, quoteAtBudget: (record, budget, now) => scannerQuotes.quote(record, budget, now), sizeAnalysis: (group,budgets,slippage,strategy,compare) => sizing.analyze(group,budgets,slippage,strategy,compare), intelligence: intelligence && analytics ? { history: (group, window, maximum) => intelligence.history(group, window, maximum), report: body => analytics.report(body), classify: (operator, body) => analytics.classify(operator, body) } : undefined })).listen(port, localExecution || publicRoutes ? "127.0.0.1" : undefined, () => {
  process.stdout.write(`paritypilot-backend listening on ${port} (${service.health.store}, operator auth ${auth ? "configured" : "disabled"})\n`);
});

if (process.env.CATALOG_REFRESH === "1") {
  // Keep market quotes inside their five-second freshness window for the scanner.
  scheduledTasks.push(setInterval(() => { void refresh(); }, 5_000));
  void refresh();
}

if (publicRoutes && operations) {
  const prune = () => queueSecondary("challenge_prune", () => operations.pruneExpired());
  scheduledTasks.push(setInterval(prune, 60 * 60 * 1_000).unref());
  prune();
}


if (db && settlementService && process.env.CATALOG_REFRESH === "1") {
  const watch = new SettlementWatch(db, service, settlementService);
  scheduledTasks.push(setInterval(() => queueSecondary("settlement_watch", () => watch.run()), 60_000).unref());
}

async function stop() {
  if (stopping) return;
  stopping = true;
  scheduledTasks.forEach(timer => clearInterval(timer));
  // Each sender commits its broadcasting state before RPC dispatch, including across forced shutdown.
  const deadline = setTimeout(() => {
    process.stderr.write("Shutdown deadline exceeded. Pending broadcasts require reconciliation.\n");
    process.exit(1);
  }, 25_000).unref();
  const closed = new Promise<void>(resolve => server.close(() => resolve()));
  await Promise.allSettled([closed, refreshInFlight, ...secondaryInFlight.values()]);
  try { await db?.$disconnect(); }
  finally { clearTimeout(deadline); }
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => { void stop().catch(() => { process.exitCode = 1; }); });
}
