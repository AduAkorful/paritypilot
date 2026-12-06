import { openDatabase } from "./db.js";
import { CachedCatalogStore } from "./catalog/cached-store.js";
import { supportedOutcomeCount } from "@paritypilot/domain";
import type { OutcomeBoardView } from "@paritypilot/domain";
import { PublicKey } from "@solana/web3.js";
import { TrackedMarketAlerts } from "./notifications/alerts.js";
import { AlertPreferences, alertPreferenceRoutes } from "./notifications/preferences.js";
import { PushDelivery } from "./notifications/push-delivery.js";
import { ScannerQuotes } from "./catalog/scanner-quotes.js";
import { SizeAnalysisService } from "./catalog/size-analysis.js";
import { MarketIntelligence } from "./intelligence/history.js";
import { IntelligenceAnalytics } from "./intelligence/analytics.js";
import { PublicMetrics } from "./intelligence/public.js";
import { createServer } from "node:http";
import { PrismaClient } from "@prisma/client";
import { readOwnerBalances } from "@paritypilot/protocol/balances";
import { assertDevnetSendAllowed, DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID, loadNetworkConfig, openReadClient, readLpPosition } from "@paritypilot/protocol";
import { isOperator, operatorAllowlist } from "./operators.js";
import { OperatorAuth, PrismaChallengeStore, validAudience } from "./operator-auth/auth.js";
import { AutomaticApproval } from "./catalog/auto-approval.js";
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
import { WindowLimiter } from "./rate-limit.js";

const network = loadNetworkConfig();
const port = Number(process.env.PORT ?? 4000);
const useDatabase = process.env.CATALOG_STORE === "database";
const db = useDatabase ? openDatabase() : null;
// Prisma runs one query at a time on a connection. Sends, claims and signed reads keep the first to themselves;
// recorded prices, the reports read from them and the catalog's price write-back share a second, so a report
// that reads for seconds never holds up a trade or a price pass.
// INVARIANT: this second connection only reads. Every write goes through `db`, which runs one statement or
// transaction at a time; a write here met an open send or sale and failed it with "database is locked".
const backgroundDb = useDatabase ? openDatabase() : null;
const describeFailure = (error: unknown) => `${(error as { name?: string })?.name ?? "Error"}: ${String((error as { message?: unknown })?.message ?? "").replace(/\s+/g, " ").replace(/[a-z]+:\/\/\S+/gi, "[address]").slice(-200)}`;
const cachedStore = db && backgroundDb ? new CachedCatalogStore(new PrismaCatalogStore(db), undefined, error => { process.stderr.write(`catalog_flush_failed ${describeFailure(error)}\n`); }) : null;
const service = new CatalogService(cachedStore ?? new MemoryCatalogStore(), { programId: network.programId, collateralMint: network.collateralMint }, useDatabase ? "database" : "memory");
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

// The board asks for every market at once. Sizing is cached per snapshot; this keeps the listing lookups to one pass every few seconds.
const OUTCOME_BOARD_SECONDS = 3;
const outcomeBoards = new Map<string, { atMs: number; view: Promise<OutcomeBoardView> }>();
function outcomeBoard(amountMicro: bigint): Promise<OutcomeBoardView> {
  const key = amountMicro.toString(), cached = outcomeBoards.get(key);
  if (cached && Date.now() - cached.atMs < OUTCOME_BOARD_SECONDS * 1000) return cached.view;
  const view = (async () => {
    const markets: OutcomeBoardView["markets"] = [];
    for (const record of await service.list()) {
      if (record.approvalStatus !== "approved") continue;
      const snapshot = scannerQuotes.snapshot(record.groupAddress);
      if (!snapshot) continue;
      // A market that is closed, unpriced or above its limit at this amount is simply not on the board.
      const quotes = await sizing.outcomes(record.groupAddress, amountMicro, snapshot).catch(() => null);
      if (quotes) markets.push({ ...quotes, name: snapshot.group.name });
    }
    return { amountMicro: key, markets };
  })();
  if (outcomeBoards.size >= 8) outcomeBoards.delete(outcomeBoards.keys().next().value!);
  outcomeBoards.set(key, { atMs: Date.now(), view });
  view.catch(() => outcomeBoards.delete(key));
  return view;
}
const intelligence = backgroundDb ? new MarketIntelligence(backgroundDb, service, network, undefined, undefined, db!) : null;
const alerts = db ? new TrackedMarketAlerts(db,service,(record,budget,nowUnix,strategy)=>scannerQuotes.quote(record,budget,nowUnix,strategy)) : null;
const pushDelivery = db ? new PushDelivery(db) : null;
const analytics = backgroundDb && intelligence ? new IntelligenceAnalytics(backgroundDb, service, network, intelligence, undefined, db!) : null;
const publicMetrics = backgroundDb && intelligence ? new PublicMetrics(backgroundDb, service, network, intelligence) : null;
// The Monitor's first report reads a week of readings per market. It is prepared shortly after start, so the
// first visitor does not wait for it.
if (publicMetrics) setTimeout(() => { void publicMetrics.parity().catch(() => {}); }, 20_000).unref();
const realtime = new RealtimeHub();
const accountWatch = network.wsUrl ? new HeliusAccountWatch(network) : null;

const secondaryInFlight = new Map<string, Promise<unknown>>();
const scheduledTasks: NodeJS.Timeout[] = [];
let stopping = false;
function queueSecondary(name: string, task: () => Promise<unknown>) {
  if (stopping || secondaryInFlight.has(name)) return;
  const running = task().catch(error => {
    process.stderr.write(`catalog_${name}_failed ${describeFailure(error)}\n`);
  }).finally(() => secondaryInFlight.delete(name));
  secondaryInFlight.set(name, running);
}

// Full program discovery is the most expensive RPC read; reviewed markets are re-priced every refresh regardless.
const discoverySeconds = Math.max(30, Number(process.env.CATALOG_DISCOVERY_SECONDS ?? 300) || 300);
// One call reads up to this many markets; they are priced and published together.
const REFRESH_BATCH_SIZE = 24;
const READ_DEADLINE_MS = 8_000;
const refreshSeconds = Math.min(30, Math.max(2, Number(process.env.CATALOG_REFRESH_SECONDS ?? 5) || 5));
// Off unless asked for: third-party markets that pass every onchain check are listed without an operator's signature.
const automaticLimit = Math.min(40, Math.max(1, Number(process.env.CATALOG_AUTO_APPROVE_LIMIT ?? 12) || 12));
const automaticApproval = process.env.CATALOG_AUTO_APPROVE === "1" ? new AutomaticApproval(service, automaticLimit) : null;
let discoveredAt = 0;
let refreshInFlight: Promise<boolean> | null = null;
let streamRefreshRequested = false;
// One missed pass leaves prices at most this old before the service is reported as unavailable.
const MISSED_PASS_GRACE_SECONDS = 20;
const RETRY_DELAY_MS = 500;
async function refresh(): Promise<boolean> {
  if (stopping) return true;
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = performRefresh();
  try { return await refreshInFlight; } finally { refreshInFlight = null; }
}

/**
 * Paces the price passes from when each one started. A fixed timer skipped a whole interval whenever a pass
 * overran it, and waited a full interval after a missed pass, which is how quotes aged past their window.
 * A pass that overran is followed at once; a missed one is retried after a short pause.
 */
let refreshTimer: NodeJS.Timeout | null = null;
function scheduleRefresh(delayMs: number) {
  if (stopping) return;
  refreshTimer = setTimeout(async () => {
    const startedAt = Date.now();
    const ok = await refresh().catch(() => false);
    scheduleRefresh(ok ? Math.max(0, refreshSeconds * 1_000 - (Date.now() - startedAt)) : RETRY_DELAY_MS);
  }, delayMs);
}

/**
 * Reads every group on the program to find new markets. It takes far longer than a price update, so it runs
 * beside the fast refresh and leaves the markets that refresh owns untouched.
 */
let discoveryInFlight: Promise<void> | null = null;
async function discover(): Promise<void> {
  try {
    const read = await Promise.race([readDevnetCatalog(network), new Promise<null>(resolve => setTimeout(() => resolve(null), 120_000).unref())]);
    if (!read) return;
    if (read.chainHalted || stopping) return;
    const publishedAt = Math.floor(Date.now() / 1000);
    const keep = new Set(approvedRefreshTargets(await service.list(), publishedAt));
    await scannerQuotes.publish(service, read, publishedAt, true, keep);
    // Only a discovery pass prices candidates, so that is the only pass with the fresh quote an approval needs.
    if (automaticApproval) await automaticApproval.run(publishedAt);
    realtime.marketChanged(publishedAt);
  } catch (error) {
    process.stderr.write("catalog_discovery_failed "+(error instanceof Error?error.message.slice(0,200):"")+"\n");
  }
}

async function performRefresh(): Promise<boolean> {
  try {
    const started = Math.floor(Date.now() / 1000);
    if (started - discoveredAt >= discoverySeconds && !discoveryInFlight) {
      discoveredAt = started;
      discoveryInFlight = discover().finally(() => { discoveryInFlight = null; });
    }
    const listed = await service.list();
    const approved = approvedRefreshTargets(listed, started);
    const knownLegs = new Map(listed.filter(record => supportedOutcomeCount(record.legAddresses.length)).map(record => [record.groupAddress, record.legAddresses]));
    if (approved.length === 0) {
      // Nothing is listed yet, so the discovery read is the only source of chain health.
      await discoveryInFlight;
      service.noteAttempt(Math.floor(Date.now() / 1000), false, null);
      return true;
    }
    // Reading, pricing and publishing a few markets at a time keeps each quote young when it is published.
    const batches = Array.from({ length: Math.ceil(approved.length / REFRESH_BATCH_SIZE) }, (_, index) => approved.slice(index * REFRESH_BATCH_SIZE, (index + 1) * REFRESH_BATCH_SIZE));
    let publishedAt = started;
    const reads = await Promise.all(batches.map(async batch => {
      // A provider call that never answers must not freeze the loop: the batch is skipped and its last prices stay.
      const read = await Promise.race([readDevnetCatalog(network, batch, knownLegs), new Promise<null>(resolve => setTimeout(() => resolve(null), READ_DEADLINE_MS).unref())]);
      if (!read) return null;
      if (read.chainHalted) return read;
      publishedAt = Math.floor(Date.now() / 1000);
      await scannerQuotes.publish(service, read, publishedAt, false);
      return read;
    }));
    const answered = reads.filter(read => read !== null);
    if (answered.length === 0) { service.noteMissedAttempt(Math.floor(Date.now() / 1000), "devnet_catalog_unavailable", MISSED_PASS_GRACE_SECONDS); return false; }
    const halted = answered.find(read => read.chainHalted);
    if (halted) {
      service.noteMissedAttempt(Math.floor(Date.now() / 1000), halted.reason ?? "devnet_catalog_unavailable", MISSED_PASS_GRACE_SECONDS);
      return false;
    }
    const result = { groups: answered.flatMap(read => read.groups), rows: answered.flatMap(read => read.rows) };
    service.noteAttempt(Math.floor(Date.now() / 1000), false, null);
    // Every pass carries new quotes, so open pages are told to refetch right away instead of waiting for their poll.
    realtime.marketChanged(publishedAt);
    streamRefreshRequested = false;
    // Keeping the account subscriptions in step is bookkeeping; the next price pass does not wait for it.
    if (accountWatch) queueSecondary("account_watch", async () => {
      const addresses = (await service.list()).filter(record => approved.includes(record.groupAddress) && record.observation)
        .flatMap(record => [record.groupAddress, ...record.observation!.legs.map(leg => leg.address)]);
      await accountWatch.sync(addresses);
    });
    if (intelligence) queueSecondary("history", () => intelligence.capture(result.groups.map(group => group.observedAtUnix), result.rows));
    if (alerts) queueSecondary("alerts", () => alerts.run(Math.floor(Date.now() / 1000)));
    if (pushDelivery) queueSecondary("push", () => pushDelivery.run());
  } catch {
    // The last prices stay readable while the chain or the store is unreachable; responses mark them as delayed.
    service.noteMissedAttempt(Math.floor(Date.now() / 1000), "catalog_persistence_failed", MISSED_PASS_GRACE_SECONDS);
    return false;
  }
  return true;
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
  throw new Error("Public preview requires HTTPS frontend origin, the database, catalog refresh, and disabled senders.");
}
if (localExecution) {
  // The local sender only ever runs against a database file on this machine.
  if (!db || (localGap !== undefined && (!/^\d{1,8}$/.test(localGap) || BigInt(localGap) > 10_000_000n)) || !(process.env.DATABASE_URL ?? "").startsWith("file:")) {
    throw new Error("Local execution requires a local database file and a valid manual gap bound if configured.");
  }
}
const controlledGroup = process.env.HOSTED_DEVNET_GROUP || undefined;
if ((publicPreview || hostedExecution) && controlledGroup && new PublicKey(controlledGroup).toBase58() !== controlledGroup) {
  throw new Error("The current controlled market must use a canonical address.");
}
// Wallet kinds whose one-transaction basket passed a recorded measurement, e.g. "guest,phantom".
const atomicWallets = [...new Set((process.env.HOSTED_ATOMIC_WALLETS ?? "").split(",").map(kind => kind.trim().toLowerCase()).filter(Boolean))];
if (atomicWallets.some(kind => !/^[a-z0-9-]{1,32}$/.test(kind))) throw new Error("HOSTED_ATOMIC_WALLETS must be a comma-separated list of wallet kinds.");
let hostedPolicy: HostedPolicy | undefined;
if (hostedExecution) {
  const group = controlledGroup;
  if (!db || localExecution || process.env.CATALOG_REFRESH !== "1" ||
      !allowsHostedOrigin(frontendOrigin) || !allowsHostedOrigin(walletAudience)) {
    throw new Error("Hosted Devnet execution requires HTTPS origins (or trusted HTTP loopback), the database and catalog refresh.");
  }
  assertDevnetSendAllowed({ ...network, genesisHash: await openReadClient(network, 5_000).connection.getGenesisHash() });
  // HOSTED_DEVNET_GROUP is optional: set, it limits buying to that one market; unset, every listed market can be bought.
  hostedPolicy = new HostedPolicy(db, service, group ?? null, atomicWallets);
}
const WALLET_READS_PER_MINUTE = 60;
const publicRoutes = publicPreview || hostedExecution;
// A managed host (Render and the like) routes public traffic to the container's own interface, so the hosted
// profile may be told to listen beyond loopback. Local execution never may: it has no origin checks.
const publicBind = process.env.LISTEN_HOST;
if (publicBind !== undefined && (publicBind !== "0.0.0.0" || !publicRoutes || localExecution)) {
  throw new Error("LISTEN_HOST may only be 0.0.0.0, and only for the public preview or hosted Devnet execution.");
}
const listenHost = publicBind ?? (localExecution || publicRoutes ? "127.0.0.1" : undefined);
// The platform's proxy names the visitor in a header of its own. It is used only to keep rate limits per visitor.
const clientIpHeader = process.env.CLIENT_IP_HEADER?.toLowerCase();
if (clientIpHeader !== undefined && (!/^[a-z0-9-]{1,40}$/.test(clientIpHeader) || publicBind === undefined)) {
  throw new Error("CLIENT_IP_HEADER must be a header name, and needs LISTEN_HOST.");
}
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
    const positions = new WalletPositionOverview(db, directory, network, service, group => scannerQuotes.snapshot(group));
    // A basket run reads the wallet after each buy; eight buys inside a minute passed the old limit of 20 and stopped the run.
    const walletUsage = new WindowLimiter(WALLET_READS_PER_MINUTE);
    const limitVerifiedWallet = publicRoutes ? (wallet: string) => {
      if (!walletUsage.take(wallet)) throw new CatalogRequestError("Too many wallet operations. Retry shortly.", 429);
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
    const tracking = new BasketTrackingService(db, service, network, undefined, group => scannerQuotes.snapshot(group));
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
const fallbackLiveHealth = { configured: false, connected: false, subscriptionCount: 0, lastNotificationUnix: null, reconnects: 0, fallbackMode: true };
// A cluster's genesis hash never changes; one successful read serves every later request.
let genesisHash: Promise<string> | undefined;
const server = createServer(createCatalogHandler({
  service,
  publicPreview: publicRoutes,
  frontendOrigin,
  controlledGroupAddress: publicRoutes ? controlledGroup : undefined,
  trustedLocalProxy: publicRoutes && process.env.TRUST_LOCAL_PROXY === "1",
  clientIpHeader,
  marketAvailability: hostedPolicy && (group => hostedPolicy!.availability(group)),
  readiness: () => catalogReadiness(db, service, Math.floor(Date.now() / 1000)),
  capabilities: {
    manualTrade: walletRoute !== undefined && (localGap !== undefined || !!hostedPolicy),
    claims: walletRoute !== undefined && (localClaims || !!hostedPolicy),
    atomic: !!hostedPolicy && atomicWallets.length > 0,
  },
  cluster: network.cluster,
  walletBalances: wallet => readOwnerBalances(openReadClient(network, 5_000).connection, wallet, new PublicKey(network.collateralMint)),
  genesisHash: () => genesisHash ??= openReadClient(network, 5_000).connection.getGenesisHash().catch(error => { genesisHash = undefined; throw error; }),
  auth,
  isOperator,
  refresh: async () => { await refresh(); },
  walletRoute,
  realtime,
  authorizeWalletStream: async (wallet, token) => !!db && !!await db.walletReadSession.findFirst({
    where: { tokenHash: bodyDigest(Buffer.from(token)), wallet, audience: walletAudience, expiresAt: { gt: new Date() } },
    select: { tokenHash: true },
  }),
  watchWallet: accountWatch ? (wallet, onChange) => accountWatch.watchWallet(wallet, onChange) : undefined,
  liveHealth: () => ({ helius: accountWatch?.health() ?? fallbackLiveHealth, clients: realtime.counts() }),
  operations,
  quoteAtBudget: (record, budget, now, strategy) => scannerQuotes.quote(record, budget, now, strategy),
  sizeAnalysis: (group, budgets, slippage, strategy, compare, snapshot) => sizing.analyze(group, budgets, slippage, strategy, compare, snapshot),
  marketSnapshot: group => scannerQuotes.snapshot(group),
  outcomeQuotes: (group, amount) => sizing.outcomes(group, amount, scannerQuotes.snapshot(group)),
  outcomeBoard,
  publicMetrics: publicMetrics ?? undefined,
  intelligence: intelligence && analytics ? {
    history: (group, window, maximum) => intelligence.history(group, window, maximum),
    lastRecordedPrices: group => intelligence.lastRecordedPrices(group),
    report: body => analytics.report(body),
    classify: (operator, body) => analytics.classify(operator, body),
  } : undefined,
})).listen(port, listenHost, () => {
  process.stdout.write(`paritypilot-backend listening on ${port} (${service.health.store}, operator auth ${auth ? "configured" : "disabled"})\n`);
});

if (process.env.CATALOG_REFRESH === "1") {
  // Shown quotes last for the scanner window (15 seconds); this interval keeps two or three passes inside it.
  // Account changes heard over the websocket trigger a pass at once.
  scheduleRefresh(0);
  accountWatch?.start(() => { streamRefreshRequested = true; void refresh(); });
}

if (publicRoutes && operations) {
  const prune = () => queueSecondary("challenge_prune", () => operations.pruneExpired());
  scheduledTasks.push(setInterval(prune, 60 * 60 * 1_000).unref());
  prune();
}

// Recorded prices are the bulk of the database. A hosted database with a size cap needs old ones removed; with
// no setting everything is kept. Seven days is the least the Monitor reads.
const retentionDays = process.env.OBSERVATION_RETENTION_DAYS;
if (retentionDays !== undefined && (!/^\d{1,4}$/.test(retentionDays) || Number(retentionDays) < 7)) {
  throw new Error("OBSERVATION_RETENTION_DAYS must be a whole number of days, at least 7.");
}
if (db && retentionDays !== undefined) {
  const SECONDS_PER_DAY = 86_400;
  const trim = () => queueSecondary("observation_retention", async () => {
    await db.marketObservation.deleteMany({ where: { observedAtUnix: { lt: Math.floor(Date.now() / 1_000) - Number(retentionDays) * SECONDS_PER_DAY } } });
  });
  scheduledTasks.push(setInterval(trim, 60 * 60 * 1_000).unref());
  trim();
}


if (db && settlementService && process.env.CATALOG_REFRESH === "1") {
  const watch = new SettlementWatch(db, service, settlementService);
  scheduledTasks.push(setInterval(() => queueSecondary("settlement_watch", () => watch.run()), 60_000).unref());
}

async function stop() {
  if (stopping) return;
  stopping = true;
  scheduledTasks.forEach(timer => clearInterval(timer));
  if (refreshTimer) clearTimeout(refreshTimer);
  // Each sender commits its broadcasting state before RPC dispatch, including across forced shutdown.
  const deadline = setTimeout(() => {
    process.stderr.write("Shutdown deadline exceeded. Pending broadcasts require reconciliation.\n");
    process.exit(1);
  }, 25_000).unref();
  const closed = new Promise<void>(resolve => server.close(() => resolve()));
  await Promise.allSettled([closed, refreshInFlight, discoveryInFlight, accountWatch?.stop(), ...secondaryInFlight.values()]);
  try { await cachedStore?.close(); } catch { process.stderr.write("catalog_flush_failed\n"); }
  try { await Promise.all([db?.$disconnect(), backgroundDb?.$disconnect()]); }
  finally { clearTimeout(deadline); }
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => { void stop().catch(() => { process.exitCode = 1; }); });
}
