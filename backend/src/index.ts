import { PublicKey } from "@solana/web3.js";
import { TrackedMarketAlerts } from "./notifications/alerts.js";
import { AlertPreferences, alertPreferenceRoutes } from "./notifications/preferences.js";
import { PushDelivery } from "./notifications/push-delivery.js";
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
import { approvedRefreshTargets } from "./catalog/refresh-policy.js";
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
import { RealtimeHub } from "./realtime/hub.js";
import { HeliusAccountWatch } from "./realtime/helius.js";
import { bodyDigest } from "./operator-auth/auth.js";

const network = loadNetworkConfig();
const port = Number(process.env.PORT ?? 4000);
const usePostgres = process.env.CATALOG_STORE === "postgres";
const db = usePostgres ? new PrismaClient() : null;
const service = new CatalogService(db ? new PrismaCatalogStore(db) : new MemoryCatalogStore(), { programId: network.programId, collateralMint: network.collateralMint }, usePostgres ? "postgres" : "memory");
const audience = process.env.OPERATOR_AUTH_AUDIENCE ?? "";
const auth = db && process.env.DATABASE_URL && validAudience(audience) && operatorAllowlist().size > 0 && network.cluster === "devnet" && network.programId === PREDICT_PROGRAM_ID && network.collateralMint === DEVNET_MUSDC_MINT
  ? new OperatorAuth(new PrismaChallengeStore(db), audience, (key) => isOperator(key))
  : null;

const scannerQuotes = new ScannerQuotes();
const sizing = new SizeAnalysisService(service, network, async address => {
  const row = scannerQuotes.snapshot(address);
  if (!row) throw new Error("Market snapshot is refreshing. Retry shortly.");
  return row;
});
const intelligence = db ? new MarketIntelligence(db, service, network) : null;
const alerts = db ? new TrackedMarketAlerts(db,service,(record,budget,nowUnix,strategy)=>scannerQuotes.quote(record,budget,nowUnix,strategy)) : null;
const pushDelivery = db ? new PushDelivery(db) : null;
const analytics = db && intelligence ? new IntelligenceAnalytics(db, service, network, intelligence) : null;
const realtime = new RealtimeHub();
const accountWatch = network.wsUrl ? new HeliusAccountWatch(network) : null;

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
let streamRefreshRequested = false;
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
    const approved = discovery ? undefined : approvedRefreshTargets(await service.list(), started);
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
    if (streamRefreshRequested) { realtime.marketChanged(publishedAt); streamRefreshRequested = false; }
    if (accountWatch) {
      const records = await service.list();
      const targets = approvedRefreshTargets(records, publishedAt);
      const addresses = records.filter(record => targets.includes(record.groupAddress) && record.observation)
        .flatMap(record => [record.groupAddress, ...record.observation!.legs.map(leg => leg.address)]);
      await accountWatch.sync(addresses);
    }
    if (intelligence) queueSecondary("history", () => intelligence.capture(result.groups.map(group => group.observedAtUnix), result.rows));
    if (alerts) queueSecondary("alerts", () => alerts.run(Math.floor(Date.now() / 1000)));
    if (pushDelivery) queueSecondary("push", () => pushDelivery.run());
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
const allowsHostedOrigin = (value: string | undefined): value is string => {
  if (!value || !validAudience(value)) return false;
  if (value.startsWith("https://")) return true;
  try {
    const url = new URL(value);
    return process.env.TRUST_LOCAL_PROXY === "1" && url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
};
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
const controlledGroup = process.env.HOSTED_DEVNET_GROUP || undefined;
if ((publicPreview || hostedExecution) && controlledGroup && new PublicKey(controlledGroup).toBase58() !== controlledGroup) {
  throw new Error("The current controlled market must use a canonical address.");
}
let hostedPolicy: HostedPolicy | undefined;
if (hostedExecution) {
  const group = controlledGroup;
  if (!db || localExecution || process.env.CATALOG_REFRESH !== "1" ||
      !allowsHostedOrigin(frontendOrigin) || !allowsHostedOrigin(walletAudience) ||
      !group) {
    throw new Error("Hosted Devnet execution requires HTTPS origins (or trusted HTTP loopback), a single market, Postgres and catalog refresh.");
  }
  assertDevnetSendAllowed({ ...network, genesisHash: await openReadClient(network, 5_000).connection.getGenesisHash() });
  hostedPolicy = new HostedPolicy(db, service, group);
}
const publicRoutes = publicPreview || hostedExecution;
const portfolio = db ? new WalletPortfolioService(db, network) : null;
const walletAuthConfigured = validAudience(walletAudience) && network.cluster === "devnet" &&
  network.programId === PREDICT_PROGRAM_ID && network.collateralMint === DEVNET_MUSDC_MINT;
const settlementService = db && walletAuthConfigured
  ? new WalletSettlementService(db, network, undefined, undefined, localClaims || !!hostedPolicy) : null;
const walletRoute = db && portfolio && settlementService
  ? (() => {
    const directory = new WalletMarketDirectory(db, service, network);
    const exits = new WalletExitEstimates(db, network);
    const lpDirectory = publicRoutes ? null : new WalletLpDirectory(service, network);
    const positions = new WalletPositionOverview(db, directory, network, service);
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
    const portfolioRoutes = walletRoutes(new WalletReadAuth(db, walletAudience, undefined, "portfolio", limitVerifiedWallet), (wallet, market, mode, scope) => portfolio.readBatch(wallet, market, mode, scope), {
      discover: (wallet, cursor, scope) => directory.discover(wallet, cursor, undefined, scope),
      exit: (wallet, market, mint) => exits.read(wallet, market, mint),
      ...(lpDirectory ? {
        lp: (wallet: string, market: string) => readLpPosition(openReadClient(network).client, network, new PublicKey(wallet), new PublicKey(market)),
        lpDiscover: (wallet: string, cursor?: string) => lpDirectory.discover(wallet, cursor),
      } : {}),
      positions: (wallet, marketCursor, basketCursor, scope) => positions.read(wallet, marketCursor, basketCursor, scope),
      activity: (wallet, cursor, scope) => readWalletActivity(db, network.collateralMint, wallet, cursor, scope),
    });
    const alertSettings = alertPreferenceRoutes(new WalletReadAuth(db, walletAudience, undefined, "alert-settings", limitVerifiedWallet),new AlertPreferences(db));
    const notifications = notificationRoutes(new WalletReadAuth(db, walletAudience, undefined, "notifications", limitVerifiedWallet), new WalletNotifications(db));
    const tracking = new BasketTrackingService(db, service, network);
    const localSend = hostedPolicy ? new LocalManualSend(tracking, network, 10_000_000n, hostedPolicy)
      : localGap === undefined ? undefined : new LocalManualSend(tracking, network, BigInt(localGap));
    const trackingRoutes = basketRoutes(new WalletReadAuth(db, walletAudience, undefined, "baskets", limitVerifiedWallet), tracking, localSend);
    const settlement = settlementRoutes(new WalletReadAuth(db, walletAudience, undefined, "settlement", limitVerifiedWallet), settlementService);
    const claims = claimRoutes(new WalletReadAuth(db, walletAudience, undefined, "claims", limitVerifiedWallet), new LocalClaims(db, network, localClaims || !!hostedPolicy, hostedPolicy));
    return async (path: string, body: unknown, bytes: Uint8Array, headers: import("node:http").IncomingHttpHeaders) => {
      const result = path.startsWith("/wallet/claims") ? await claims(path, body, bytes, headers)
        : path.startsWith("/wallet/alert-settings") ? await alertSettings(path, body, bytes, headers)
        : path.startsWith("/wallet/notifications") ? await notifications(path, body, bytes, headers)
        : path.startsWith("/wallet/settlement") ? await settlement(path, body, bytes, headers)
        : path.startsWith("/wallet/baskets") ? await trackingRoutes(path, body, bytes, headers)
        : await portfolioRoutes(path, body, bytes, headers);
      const action = body && typeof body === "object" && !Array.isArray(body) && "action" in body ? String(body.action) : "";
      if (result.status >= 200 && result.status < 300 && ["submit_devnet_leg", "submit_atomic_basket", "reconcile", "stop"].includes(action) && typeof headers["x-wallet-public-key"] === "string") {
        realtime.walletChanged(headers["x-wallet-public-key"], Math.floor(Date.now() / 1000));
      }
      if (result.status >= 200 && result.status < 300 && ["submit", "reconcile"].includes(action) && path.startsWith("/wallet/claims") && typeof headers["x-wallet-public-key"] === "string") {
        realtime.walletChanged(headers["x-wallet-public-key"], Math.floor(Date.now() / 1000));
      }
      return result;
    };
  })() : undefined;
const operations = db ? new OperatorReadiness(db, service, network, { operator: auth !== null, wallet: walletRoute !== undefined }) : undefined;
const server = createServer(createCatalogHandler({ service, publicPreview: publicRoutes, frontendOrigin, controlledGroupAddress: publicRoutes ? controlledGroup : undefined, trustedLocalProxy: publicRoutes && process.env.TRUST_LOCAL_PROXY === "1", marketAvailability: hostedPolicy && (group => hostedPolicy!.availability(group)), readiness: () => catalogReadiness(db, service, Math.floor(Date.now() / 1000)), capabilities: { manualTrade: walletRoute !== undefined && (localGap !== undefined || !!hostedPolicy), claims: walletRoute !== undefined && (localClaims || !!hostedPolicy), atomic: !!hostedPolicy }, cluster: network.cluster, auth, isOperator, refresh, walletRoute, realtime, authorizeWalletStream: async (wallet, token) => !!db && !!await db.walletReadSession.findFirst({ where: { tokenHash: bodyDigest(Buffer.from(token)), wallet, audience: walletAudience, expiresAt: { gt: new Date() } }, select: { tokenHash: true } }), watchWallet: accountWatch ? (wallet, onChange) => accountWatch.watchWallet(wallet, onChange) : undefined, liveHealth: () => ({ helius: accountWatch?.health() ?? { configured: false, connected: false, subscriptionCount: 0, lastNotificationUnix: null, reconnects: 0, fallbackMode: true }, clients: realtime.counts() }), operations, quoteAtBudget: (record, budget, now, strategy) => scannerQuotes.quote(record, budget, now, strategy), sizeAnalysis: (group,budgets,slippage,strategy,compare,snapshot) => sizing.analyze(group,budgets,slippage,strategy,compare,snapshot), marketSnapshot: group => scannerQuotes.snapshot(group), intelligence: intelligence && analytics ? { history: (group, window, maximum) => intelligence.history(group, window, maximum), lastRecordedPrices: group => intelligence.lastRecordedPrices(group), report: body => analytics.report(body), classify: (operator, body) => analytics.classify(operator, body) } : undefined })).listen(port, localExecution || publicRoutes ? "127.0.0.1" : undefined, () => {
  process.stdout.write(`paritypilot-backend listening on ${port} (${service.health.store}, operator auth ${auth ? "configured" : "disabled"})\n`);
});

if (process.env.CATALOG_REFRESH === "1") {
  // Keep market quotes inside their five-second freshness window for the scanner.
  scheduledTasks.push(setInterval(() => { void refresh(); }, 5_000));
  void refresh();
  accountWatch?.start(() => { streamRefreshRequested = true; void refresh(); });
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
  await Promise.allSettled([closed, refreshInFlight, accountWatch?.stop(), ...secondaryInFlight.values()]);
  try { await db?.$disconnect(); }
  finally { clearTimeout(deadline); }
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => { void stop().catch(() => { process.exitCode = 1; }); });
}
