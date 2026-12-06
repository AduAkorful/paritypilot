import { MAX_OUTCOMES } from "@paritypilot/domain";
import { isIP } from "node:net";
import { PublicKey } from "@solana/web3.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { CatalogRequestError, type CatalogService } from "./catalog/service.js";
import { partnerLoopback, partnerRead } from "./partner/api.js";
import type { CatalogRecord } from "./catalog/store.js";
import { routeCatalog } from "./catalog/http.js";
import { MAX_BUDGET_MICRO, type GroupQuote, type Strategy } from "@paritypilot/domain";
import { historyWindow } from "./intelligence/history.js";
import type { SizeSnapshot } from "./catalog/size-analysis.js";
import { OperatorAuth } from "./operator-auth/auth.js";
import type { RealtimeHub } from "./realtime/hub.js";
import { ConnectionBudget, WindowLimiter, clientKey } from "./rate-limit.js";

export function createCatalogHandler(options: {
  service: CatalogService;
  readiness?: () => Promise<{ ready: boolean; reason: string | null }>;
  capabilities?: { manualTrade: boolean; claims: boolean; atomic: boolean };
  publicPreview?: boolean;
  trustedLocalProxy?: boolean;
  /** Set only behind a platform proxy that owns this header; its first address is the visitor. */
  clientIpHeader?: string;
  controlledGroupAddress?: string;
  marketAvailability?: (group: string) => Promise<unknown>;
  frontendOrigin?: string;
  cluster: string;
  auth: OperatorAuth | null;
  isOperator: (key: string) => boolean;
  refresh: () => Promise<void>;
  intelligence?: { history: (group: string, window: "24h" | "7d" | "30d", maximum: number) => Promise<unknown>; lastRecordedPrices?: (group: string) => Promise<unknown>; report: (body: Record<string, unknown>) => Promise<unknown>; classify: (operator: string, body: Record<string, unknown>) => Promise<unknown> };
  publicMetrics?: { stats: () => Promise<unknown>; parity: () => Promise<unknown> };
  quoteAtBudget?: (record: CatalogRecord, budget: bigint, nowUnix: number, strategy?: "yes" | "no") => GroupQuote | null;
  sizeAnalysis?: (group: string, budgets: bigint[], slippageBps: number, strategy: Strategy, compare?: boolean, snapshot?: SizeSnapshot) => Promise<unknown>;
  marketSnapshot?: (group: string) => SizeSnapshot | null;
  outcomeQuotes?: (group: string, amountMicro: bigint) => Promise<unknown>;
  /** Both ways to back every outcome of every market that is trading, for the board. */
  outcomeBoard?: (amountMicro: bigint) => Promise<unknown>;
  operations?: { inspect: () => Promise<unknown>; pruneExpired: () => Promise<unknown> };
  walletRoute?: (path: string, body: unknown, bytes: Uint8Array, headers: IncomingMessage["headers"]) => Promise<{ status: number; body: unknown }>;
  realtime?: RealtimeHub;
  authorizeWalletStream?: (wallet: string, token: string) => Promise<boolean>;
  liveHealth?: () => unknown;
  /** A wallet's SOL and test USDC, read through the server's own RPC so the browser does not depend on a public endpoint. */
  walletBalances?: (wallet: PublicKey) => Promise<{ solLamports: bigint; musdcMicro: bigint | null }>;
  genesisHash?: () => Promise<string>;
  watchWallet?: (wallet: string, onChange: () => void) => (() => void) | undefined;
}) {
  // Pages refetch on every price update (about ten a minute). Sizing is cached per snapshot, so only
  // history and the uncached analysis stay expensive.
  const publicCostRate = new WindowLimiter(300);
  const walletRate = new WindowLimiter(options.trustedLocalProxy ? 60 : 20);
  const streamAttempts = new WindowLimiter(30);
  // Long-lived event streams: a few tabs per client, bounded overall so streams cannot exhaust sockets.
  const marketStreams = new ConnectionBudget(6, 2_000);
  const walletStreams = new ConnectionBudget(6, 1_000);
  const walletStreamsPerWallet = new ConnectionBudget(4, Number.MAX_SAFE_INTEGER);
  let walletReadsActive = 0;
  let analysisActive = false;
  const partnerRate = new WindowLimiter(60);
  const SLOW_REQUEST_MS = 300;
  // Sends and reconciliation get their own pool so slow portfolio reads cannot starve them.
  let walletWritesActive = 0;
  let partnerReadsActive = 0;
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify(body, (_key, value) => typeof value === "bigint" ? value.toString() : value));
    };
    let requestAction = "";
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      const method = request.method ?? "GET";
      // One line per write and per slow read, so a slow step on the hosted service can be traced to its request.
      // The path carries market and basket ids only; the query string, which can hold a wallet, is left out.
      const startedAt = performance.now();
      response.once("finish", () => {
        const elapsed = Math.round(performance.now() - startedAt);
        if (url.pathname !== "/live" && !url.pathname.startsWith("/events/") && method !== "OPTIONS" && (method !== "GET" || elapsed >= SLOW_REQUEST_MS)) {
          process.stdout.write(`request ${method} ${url.pathname}${requestAction ? ` ${requestAction}` : ""} ${response.statusCode} ${elapsed}ms\n`);
        }
      });
      if (options.frontendOrigin) {
        response.setHeader("vary", "Origin");
        if (request.headers.origin === options.frontendOrigin) response.setHeader("access-control-allow-origin", options.frontendOrigin);
      } else if (!options.publicPreview) response.setHeader("access-control-allow-origin", "*");
      const peer = request.socket.remoteAddress;
      const forwarded = request.headers["x-parity-client-ip"];
      const named = options.clientIpHeader ? request.headers[options.clientIpHeader] : undefined;
      const visitor = typeof named === "string" ? named.split(",")[0]!.trim() : "";
      const clientIp = clientKey(visitor && isIP(visitor) ? visitor
        : options.trustedLocalProxy && partnerLoopback(peer) && typeof forwarded === "string" && isIP(forwarded) ? forwarded : peer ?? "unknown");
      if (options.publicPreview && method === "GET" && (/^\/catalog(?:\/|$)/.test(url.pathname) || (url.pathname === "/capabilities" && url.searchParams.has("group")))) {
        const batchPriceCost = url.pathname === "/catalog/last-recorded-prices"
          ? Math.max(1, Math.ceil(url.searchParams.getAll("group").length / 10)) : 0;
        if (!publicCostRate.take(clientIp, /\/(size-analysis|history)$/.test(url.pathname) ? 5 : /\/(size-view|outcomes)$/.test(url.pathname) ? 2 : url.pathname === "/outcome-board" ? 3 : batchPriceCost || 1)) {
          response.setHeader("retry-after", "60"); send(429, { error: "Market request limit reached." }); return;
        }
      }
      response.setHeader("access-control-allow-headers", "content-type, x-operator-pubkey, x-operator-challenge, x-operator-signature, x-wallet-public-key, x-wallet-challenge, x-wallet-signature, x-wallet-read-session, x-paritypilot-browser");
      response.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
      if (method === "OPTIONS") { response.writeHead(204); response.end(); return; }
      if (method === "GET" && url.pathname === "/live") { send(200, { live: true }); return; }
      if (method === "GET" && url.pathname === "/realtime-health") { send(200, options.liveHealth?.() ?? { configured: false, fallbackMode: true }); return; }
      if (method === "GET" && url.pathname.startsWith("/events/") && !streamAttempts.take(clientIp)) {
        response.setHeader("retry-after", "60"); send(429, { error: "Too many live-update connections. Retry shortly." }); return;
      }
      if (method === "GET" && url.pathname === "/events/markets") {
        if (url.search || !options.realtime) { send(503, { error: "Live market updates are unavailable." }); return; }
        const release = marketStreams.acquire(clientIp);
        if (!release) { send(429, { error: "Too many open live-update streams." }); return; }
        response.once("close", release);
        options.realtime.attachMarket(response); return;
      }
      if (method === "GET" && url.pathname === "/events/wallet") {
        const wallet = request.headers["x-wallet-public-key"], token = request.headers["x-wallet-read-session"];
        if (url.search || !options.realtime || typeof wallet !== "string" || typeof token !== "string" ||
            !/^[A-Za-z0-9_-]{43}$/.test(token) || !options.authorizeWalletStream || !await options.authorizeWalletStream(wallet, token)) {
          send(401, { error: "A current wallet read session is required." }); return;
        }
        let key: PublicKey;
        try { key = new PublicKey(wallet); if (key.toBase58() !== wallet || !PublicKey.isOnCurve(key.toBytes())) throw Error(); }
        catch { send(400, { error: "A canonical wallet address is required." }); return; }
        const releaseClient = walletStreams.acquire(clientIp);
        const releaseWallet = releaseClient && walletStreamsPerWallet.acquire(key.toBase58());
        if (!releaseClient || !releaseWallet) { releaseClient?.(); send(429, { error: "Too many open live-update streams." }); return; }
        response.once("close", () => { releaseClient(); releaseWallet(); });
        options.realtime.attachWallet(key.toBase58(), response);
        const stopWalletWatch = options.watchWallet?.(key.toBase58(), () => options.realtime?.walletChanged(key.toBase58(), Math.floor(Date.now() / 1000)));
        if (stopWalletWatch) response.once("close", stopWalletWatch);
        let checkingSession = false;
        const sessionCheck = setInterval(async () => {
          if (checkingSession || response.destroyed) return;
          checkingSession = true;
          try {
            if (!await options.authorizeWalletStream!(key.toBase58(), token)) {
              response.write("event: auth_expired\ndata: {}\n\n");
              response.end();
            }
          } catch { response.end(); }
          finally { checkingSession = false; }
        }, 30_000).unref();
        response.once("close", () => clearInterval(sessionCheck));
        return;
      }
      if (method === "GET" && url.pathname === "/ready") {
        const readiness = await options.readiness?.() ?? { ready: false, reason: "readiness_unconfigured" };
        send(readiness.ready ? 200 : 503, readiness);
        return;
      }
      if (method === "GET" && (url.pathname === "/network" || url.pathname === "/wallet/balances")) {
        if (!options.walletBalances || !options.genesisHash) { send(404, { error: "Not found." }); return; }
        if (!publicCostRate.take(clientIp, 1)) { send(429, { error: "Too many requests. Wait a few seconds and try again." }); return; }
        try {
          if (url.pathname === "/network") { send(200, { cluster: options.cluster, genesisHash: await options.genesisHash() }); return; }
          const address = url.searchParams.get("address") ?? "";
          let wallet: PublicKey | null = null;
          try { wallet = new PublicKey(address); } catch { /* Invalid address. */ }
          if (!wallet || wallet.toBase58() !== address || url.searchParams.size !== 1) { send(400, { error: "A wallet address is required." }); return; }
          send(200, await options.walletBalances(wallet));
        } catch { send(503, { error: "Devnet could not be read. Try again." }); }
        return;
      }
      if (method === "GET" && url.pathname === "/capabilities") {
        if (url.searchParams.has("group")) {
          const group = url.searchParams.get("group")!;
          let canonical = false;
          try { canonical = new PublicKey(group).toBase58() === group; } catch { /* Invalid group. */ }
          if (!canonical || url.searchParams.size !== 1) { send(400, { error: "A canonical group address is required." }); return; }
          const refusal = { enabled: false, reason: "Hosted execution is unavailable." };
          send(200, await options.marketAvailability?.(group) ?? { buy: refusal, reduce: refusal, claim: refusal });
          return;
        }
        send(200, options.capabilities ?? { manualTrade: false, claims: false, atomic: false });
        return;
      }
      if (options.publicPreview && (url.pathname.startsWith("/operator/") ||
          url.pathname.startsWith("/operations/") || method === "POST" && url.pathname.startsWith("/catalog/"))) {
        send(404, { error: "Route unavailable." });
        return;
      }
      if (url.pathname === "/api/v1" || url.pathname.startsWith("/api/v1/")) {
        if (options.publicPreview) { send(404, { error: "Route unavailable." }); return; }
        if (method !== "GET") { send(405, { error: "This API is read-only." }); return; }
        if (!partnerLoopback(request.socket.remoteAddress)) { send(403, { error: "Local API access only." }); return; }
        if (options.cluster !== "devnet") { send(503, { error: "Devnet API unavailable." }); return; }
        const now = Date.now(), ip = request.socket.remoteAddress ?? "unknown";
        if (!partnerRate.take(ip)) { response.setHeader("retry-after", "60"); send(429, { error: "API request limit reached." }); return; }
        if (partnerReadsActive >= 4) { send(503, { error: "API reads are busy." }); return; }
        partnerReadsActive++;
        try { const result = await partnerRead({url,service:options.service,history:options.intelligence?.history,nowUnix:Math.floor(now/1000)}); send(result.status,result.body); }
        finally { partnerReadsActive--; }
        return;
      }
      let bytes = Buffer.alloc(0);
      let body: unknown = {};
      if (method === "POST") {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of request) {
          const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += part.length;
          if (size > 32_000) { send(413, { ok: false, error: "Request body is too large." }); return; }
          chunks.push(part);
        }
        bytes = Buffer.concat(chunks);
        if (bytes.length) {
          try { body = JSON.parse(bytes.toString("utf8")); } catch { send(400, { ok: false, error: "Request body is not JSON." }); return; }
        }
      }
      if (method === "POST" && url.search) { send(400, { ok: false, error: "Query strings are not allowed on signed requests." }); return; }
      if (["/wallet/challenge", "/wallet/portfolio", "/wallet/baskets/challenge", "/wallet/baskets", "/wallet/settlement/challenge", "/wallet/settlement", "/wallet/claims/challenge", "/wallet/claims", "/wallet/notifications/challenge", "/wallet/notifications", "/wallet/alert-settings/challenge", "/wallet/alert-settings"].includes(url.pathname)) {
        if (method !== "POST") { send(405, { error: "Wallet requests require POST." }); return; }
        if (!options.walletRoute) { send(503, { error: "Wallet portfolio is unavailable." }); return; }
        if (!walletRate.take(clientIp)) { send(429, { error: "Too many wallet requests. Try again shortly." }); return; }
        const action = body && typeof body === "object" && !Array.isArray(body) && "action" in body ? String((body as { action: unknown }).action) : "";
        requestAction = /^[a-z_]{1,40}$/.test(action) ? action : "";
        const writing = /^(submit|reconcile|stop|prepare)/.test(action);
        if (writing ? walletWritesActive >= (options.publicPreview ? 16 : 2) : walletReadsActive >= (options.publicPreview ? 12 : 2)) {
          send(503, { error: writing ? "Transaction requests are busy. Try again shortly." : "Wallet reads are busy. Try again shortly." }); return;
        }
        if (writing) walletWritesActive += 1; else walletReadsActive += 1;
        try { const result = await options.walletRoute(url.pathname, body, bytes, request.headers); send(result.status, result.body); }
        finally { if (writing) walletWritesActive -= 1; else walletReadsActive -= 1; }
        return;
      }
      if (method === "POST" && url.pathname === "/operator/challenge") {
        if (!options.auth) { send(503, { ok: false, error: "Operator authorization is unavailable." }); return; }
        if (!body || typeof body !== "object" || Array.isArray(body)) { send(400, { ok: false, error: "Invalid challenge request." }); return; }
        const fields = body as Record<string, unknown>;
        if ([fields.operator, fields.method, fields.path, fields.bodyHash].some((value) => typeof value !== "string")) { send(400, { ok: false, error: "Invalid challenge request." }); return; }
        try {
          const challenge = await options.auth.issue({ operator: fields.operator as string, method: fields.method as string, path: fields.path as string, bodyHash: fields.bodyHash as string });
          send(200, { ok: true, challenge });
        } catch (error) {
          if (error instanceof Error && error.message === "Invalid operator challenge request") { send(403, { ok: false, error: "Challenge refused." }); return; }
          throw error;
        }
        return;
      }
      if (method === "GET" && url.pathname === "/outcome-board") {
        if (!options.outcomeBoard) { send(503, { error: "Outcome pricing is unavailable." }); return; }
        const amount = url.searchParams.get("amount") ?? "";
        if ([...url.searchParams.keys()].some(key => key !== "amount") || url.searchParams.getAll("amount").length !== 1 || !/^(?:[1-9][0-9]{4,7}|100000000)$/.test(amount)) {
          send(400, { error: "Invalid amount." }); return;
        }
        send(200, await options.outcomeBoard(BigInt(amount)));
        return;
      }
      const outcomesPath = url.pathname.match(/^\/catalog\/([^/]+)\/outcomes$/);
      if (method === "GET" && outcomesPath) {
        if (!options.outcomeQuotes) { send(503, { error: "Outcome pricing is unavailable." }); return; }
        const amount = url.searchParams.get("amount") ?? "";
        if ([...url.searchParams.keys()].some(key => key !== "amount") || url.searchParams.getAll("amount").length !== 1 || !/^(?:[1-9][0-9]{4,7}|100000000)$/.test(amount)) {
          send(400, { error: "Invalid amount." }); return;
        }
        send(200, await options.outcomeQuotes(decodeURIComponent(outcomesPath[1]!), BigInt(amount)));
        return;
      }
      const sizeViewPath = url.pathname.match(/^\/catalog\/([^/]+)\/size-view$/);
      if (method === "GET" && sizeViewPath) {
        if (!options.sizeAnalysis || !options.marketSnapshot) { send(503, { error: "Combined market sizing is unavailable." }); return; }
        const allowed = new Set(["budget", "slippageBps", "strategy", "compare"]);
        if ([...url.searchParams.keys()].some(key => !allowed.has(key)) || url.searchParams.getAll("budget").length !== 1 ||
            url.searchParams.getAll("slippageBps").length !== 1 || url.searchParams.getAll("strategy").length !== 1 ||
            url.searchParams.getAll("compare").length > 1 || (url.searchParams.has("compare") && url.searchParams.get("compare") !== "1")) {
          send(400, { error: "Invalid combined sizing parameters." }); return;
        }
        const budget = url.searchParams.get("budget")!, slippage = url.searchParams.get("slippageBps")!, strategy = url.searchParams.get("strategy");
        if (!/^(?:[3-9]|[1-9][0-9]{1,7}|100000000)$/.test(budget) || !/^(?:[0-9]|[1-9][0-9]|100)$/.test(slippage) || (strategy !== "yes" && strategy !== "no")) {
          send(400, { error: "Invalid budget, slippage or strategy." }); return;
        }
        if (analysisActive) { send(503, { error: "Analysis is busy; retry shortly." }); return; }
        analysisActive = true;
        try {
          const result = await routeCatalog({ method, path: url.pathname, body, operator: null, cluster: options.cluster, service: options.service,
            isOperator: options.isOperator, nowUnix: Math.floor(Date.now() / 1000), refresh: options.refresh,
            budgetMicro: BigInt(budget), quoteAtBudget: options.quoteAtBudget, sizeAnalysis: options.sizeAnalysis,
            marketSnapshot: options.marketSnapshot, sizeView: { budgetMicro: BigInt(budget), slippageBps: Number(slippage), strategy, compare: url.searchParams.has("compare") } });
          send(result.status, result.body);
        } finally { analysisActive = false; }
        return;
      }
      const analysis = url.pathname.match(/^\/catalog\/([^/]+)\/size-analysis$/);
      if (method === "GET" && analysis) {
        if (!options.sizeAnalysis) { send(503,{error:"Size analysis unavailable."}); return; }
        if ([...url.searchParams.keys()].some(k=>!["budget", "slippageBps", "strategy", "compare"].includes(k)) || url.searchParams.getAll("compare").length > 1 || (url.searchParams.has("compare") && url.searchParams.get("compare") !== "1") || url.searchParams.getAll("slippageBps").length!==1 || url.searchParams.getAll("strategy").length!==1) { send(400,{error:"Invalid analysis parameters."}); return; }
        const budgets=url.searchParams.getAll("budget"), slippage=url.searchParams.get("slippageBps")!, strategy=url.searchParams.get("strategy");
        if(budgets.length<1 || budgets.length>4 || new Set(budgets).size!==budgets.length || budgets.some(v=>! /^(?:[3-9]|[1-9][0-9]{1,7}|100000000)$/.test(v)) || !/^(?:[0-9]|[1-9][0-9]|100)$/.test(slippage) || (strategy!=="no" && strategy!=="yes")){send(400,{error:"Invalid budgets, slippage or strategy."});return;}
        if(analysisActive){send(503,{error:"Analysis is busy; retry shortly."});return;}
        analysisActive=true;
        try { send(200,await options.sizeAnalysis(decodeURIComponent(analysis[1]!),budgets.map(BigInt),Number(slippage),strategy,url.searchParams.has("compare"))); }
        finally { analysisActive=false; }
        return;
      }
      if (method === "GET" && (url.pathname === "/catalog/stats" || url.pathname === "/catalog/parity")) {
        if (!options.publicMetrics) { send(503, { error: "Public metrics unavailable." }); return; }
        if (url.search) { send(400, { error: "This report does not accept query parameters." }); return; }
        send(200, await (url.pathname === "/catalog/stats" ? options.publicMetrics.stats() : options.publicMetrics.parity())); return;
      }
      const history = url.pathname.match(/^\/catalog\/([^/]+)\/history$/);
      if (method === "GET" && history) {
        if (!options.intelligence) { send(503, { error: "Market history unavailable." }); return; }
        if ([...url.searchParams.keys()].some(k => !["window", "points"].includes(k)) || ["window", "points"].some(k=>url.searchParams.getAll(k).length>1)) { send(400, { error: "Unknown or duplicate history parameter." }); return; }
        const window = historyWindow(url.searchParams.get("window") ?? undefined), maximum = Number(url.searchParams.get("points") ?? 360);
        send(200, await options.intelligence.history(decodeURIComponent(history[1]!), window, maximum)); return;
      }
      if (method === "GET" && url.pathname === "/catalog/last-recorded-prices") {
        const groups = url.searchParams.getAll("group");
        if (!options.intelligence?.lastRecordedPrices) { send(503, { error: "Market history unavailable." }); return; }
        let valid = groups.length > 0 && groups.length <= 100 && new Set(groups).size === groups.length;
        if (valid) valid = groups.every(group => {
          try { return new PublicKey(group).toBase58() === group; } catch { return false; }
        });
        if (!valid || [...url.searchParams.keys()].some(key => key !== "group")) { send(400, { error: "Choose one to 100 unique canonical market addresses." }); return; }
        const prices: unknown[] = new Array(groups.length);
        let cursor = 0;
        await Promise.all(Array.from({ length: Math.min(8, groups.length) }, async () => {
          while (cursor < groups.length) {
            const index = cursor++;
            prices[index] = await options.intelligence!.lastRecordedPrices!(groups[index]!);
          }
        }));
        send(200, { prices }); return;
      }
      const lastPrices = url.pathname.match(/^\/catalog\/([^/]+)\/last-recorded-prices$/);
      if (method === "GET" && lastPrices) {
        if (!options.intelligence?.lastRecordedPrices) { send(503, { error: "Market history unavailable." }); return; }
        if (url.search) { send(400, { error: "This historical price request does not accept query parameters." }); return; }
        send(200, await options.intelligence.lastRecordedPrices(decodeURIComponent(lastPrices[1]!))); return;
      }
      let operator: string | null = null;
      if (method === "POST") {
        if (!options.auth) { send(503, { ok: false, error: "Operator authorization is unavailable." }); return; }
        const header = (name: string) => typeof request.headers[name] === "string" ? request.headers[name] as string : "";
        operator = await options.auth.authorize({ operator: header("x-operator-pubkey"), id: header("x-operator-challenge"), signature: header("x-operator-signature"), method, path: url.pathname, body: bytes });
        if (!operator) { send(403, { ok: false, error: "Operator authorization refused." }); return; }
      }
      if (method === "POST" && ["/operations/analytics", "/operations/activity-classification"].includes(url.pathname)) {
        if (!operator || !options.isOperator(operator)) { send(403, { error: "Operator authorization required." }); return; }
        if (!options.intelligence) { send(503, { error: "Intelligence reports unavailable." }); return; }
        if (!body || typeof body !== "object" || Array.isArray(body)) { send(400, { error: "An object body is required." }); return; }
        send(200, url.pathname === "/operations/analytics" ? await options.intelligence.report(body as Record<string, unknown>) : await options.intelligence.classify(operator, body as Record<string, unknown>)); return;
      }
      if (method === "POST" && ["/operations/readiness", "/operations/prune-expired-challenges"].includes(url.pathname)) {
        if (!operator || !options.isOperator(operator)) { send(403, { error: "Operator authorization required." }); return; }
        if (!options.operations) { send(503, { error: "Operations checks unavailable." }); return; }
        const result = url.pathname === "/operations/readiness" ? await options.operations.inspect() : await options.operations.pruneExpired();
        send(200, result); return;
      }
      let budgetMicro: bigint | undefined;
      let catalogStrategy: "yes" | "no" | "both" | undefined;
      if (method === "GET" && /^\/catalog(?:\/[^/]+)?$/.test(url.pathname) && url.search) {
        const budgets = url.searchParams.getAll("budget");
        const strategies = url.searchParams.getAll("strategy");
        const side = strategies[0];
        if ([...url.searchParams.keys()].some(key => key !== "budget" && !(key === "strategy" && (url.pathname === "/catalog" || url.pathname.startsWith("/catalog/") && side !== "both"))) ||
            strategies.length > 1 || (side !== undefined && side !== "yes" && side !== "no" && (url.pathname === "/catalog" ? side !== "both" : true)) ||
            budgets.length !== 1 || !/^[1-9][0-9]{0,8}$/.test(budgets[0]!) ||
            BigInt(budgets[0]!) < BigInt(MAX_OUTCOMES) || BigInt(budgets[0]!) > MAX_BUDGET_MICRO) {
          send(400, { error: "Choose one valid basket budget and strategy." });
          return;
        }
        catalogStrategy = side as "yes" | "no" | "both" | undefined;
        budgetMicro = BigInt(budgets[0]!);
      }
      const result = await routeCatalog({ method, path: url.pathname, body, operator, cluster: options.cluster, service: options.service,
        isOperator: options.isOperator, nowUnix: Math.floor(Date.now() / 1000), refresh: options.refresh,
        budgetMicro, strategy: catalogStrategy, controlledGroupAddress: options.controlledGroupAddress, quoteAtBudget: options.quoteAtBudget,
        sizeAnalysis: options.sizeAnalysis, marketSnapshot: options.marketSnapshot,
      });
      send(result.status, result.body);
    } catch (error) {
      if (error instanceof CatalogRequestError) { send(error.status, { ok: false, error: error.message, ...(error.detail ? { detail: error.detail } : {}) }); return; }
      // Unexpected failures go to the server log only; the response stays generic.
      console.error(`request failed: ${request.method} ${(request.url ?? "").split("?")[0]}`, error);
      send(503, { ok: false, error: "Request could not be completed." });
    }
  };
}
