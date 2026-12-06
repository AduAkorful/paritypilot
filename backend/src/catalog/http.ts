import { validLegIndex } from "@paritypilot/domain";
import { reviewedBy } from "./auto-approval.js";
import type { ApprovalStatus, SourceClassification, GroupQuote, ScannerCatalog, ScannerMarket, ScannerRow, ScannerSizing, Strategy } from "@paritypilot/domain";
import { DEFAULT_BUDGET_MICRO, REGULAR_CUTOFF_SECONDS, SCANNER_MAX_AGE_SECONDS, UNRESOLVED_WINNING_LEG, rankFreshQuotes } from "@paritypilot/domain";
import { CatalogRequestError, type CatalogService } from "./service.js";
import type { CatalogRecord } from "./store.js";
import type { SizeSnapshot } from "./size-analysis.js";

export type CatalogResponse = { status: number; body: unknown };

export async function routeCatalog(input: {
  method: string;
  path: string;
  body: unknown;
  operator: string | null;
  cluster: string;
  service: CatalogService;
  isOperator: (publicKey: string) => boolean;
  nowUnix: number;
  refresh: () => Promise<void>;
  budgetMicro?: bigint;
  strategy?: "yes" | "no" | "both";
  controlledGroupAddress?: string;
  quoteAtBudget?: (record: CatalogRecord, budget: bigint, nowUnix: number, strategy?: "yes" | "no") => GroupQuote | null;
  sizeAnalysis?: (group: string, budgets: bigint[], slippageBps: number, strategy: Strategy, compare?: boolean, snapshot?: SizeSnapshot) => Promise<unknown>;
  marketSnapshot?: (group: string) => SizeSnapshot | null;
  sizeView?: { budgetMicro: bigint; slippageBps: number; strategy: Strategy; compare: boolean };
}): Promise<CatalogResponse> {
  const { method, path } = input;
  if (method === "GET" && path === "/health") {
    return {
      status: 200,
      body: {
        ok: !input.service.health.tradingSuspended,
        cluster: input.cluster,
        catalog: input.service.health,
        executable: false,
      },
    };
  }
  if (method === "GET" && path === "/catalog") {
    const candidates = (await input.service.list()).filter(isPublicRecord);
    const reviewed = await Promise.all(candidates.map(async record => ({ record, audit: await input.service.approvals(record.groupAddress) })));
    const records = reviewed.flatMap(({ record, audit }) => {
      const approval = [...audit].reverse().find(event => event.newStatus === "approved" && event.fingerprint === record.approvedFingerprint && event.reviewEvidence);
      return approval ? [{ record, review: approval.reviewEvidence, by: reviewedBy(approval) }] : [];
    });
    const budget = input.budgetMicro ?? DEFAULT_BUDGET_MICRO;
    const creators = await input.service.creators(input.nowUnix);
    const rankedRows = records.map(({ record, review, by }) => {
      // A snapshot that is only old still ranks with its last quote; the row itself reports the age and blocks buying.
      const decision = input.service.currentDecision(record, input.nowUnix);
      const integrityOk = record.approvalStatus === "approved" && decision !== null &&
        (decision.integrityOk || decision.reasons.every(reason => reason === "stale_snapshot" || reason === "quote_unvalidated")) &&
        (record.observation?.startUnix ?? Infinity) <= input.nowUnix;
      const estimate = storedQuote(record)?.budgetMicro === budget.toString() ? storedQuote(record) : integrityOk
        ? input.quoteAtBudget?.(record, budget, input.nowUnix) ?? null : null;
      const no = estimate?.budgetMicro === budget.toString() ? estimate : null;
      const yes = integrityOk && input.strategy !== undefined && input.strategy !== "no" &&
        review?.resolutionModel === "exactly_one_yes_all_no_on_cancellation"
        ? input.quoteAtBudget?.(record, budget, input.nowUnix, "yes") ?? null : null;
      const quote = input.strategy === "yes" ? yes :
        yes?.eligible && (!no?.eligible || BigInt(yes.protectedSurplusMicro ?? "0") > BigInt(no.protectedSurplusMicro ?? "0")) ? yes : no;
      return { record, quote, integrityOk, by };
    });
    const rows = rankedRows.map(row => ({ ...present(row.record, input.nowUnix, input.service, row.quote), reviewedBy: row.by, creator: creators.get(row.record.authority) }));
    const byAddress = new Map(rows.map(row => [row.groupAddress, row]));
    const protectedRanking = rankFreshQuotes(rankedRows, input.nowUnix, Number.MAX_SAFE_INTEGER).map(row => byAddress.get(row.record.groupAddress)!);
    const last = input.service.health.lastSuccessUnix;
    const age = last === null ? null : input.nowUnix - last;
    const body: ScannerCatalog = {
      asOfUnix: input.nowUnix, requestedBudgetMicro: budget.toString(),
      ...(input.strategy ? { requestedStrategy: input.strategy } : {}), lastSuccessfulRefreshUnix: last,
      connection: input.service.health.tradingSuspended || age === null || age < 0 ? "unavailable" :
        age > SCANNER_MAX_AGE_SECONDS ? "stale" : "current",
      controlledGroupAddress: input.controlledGroupAddress,
      quoteCoverage: { reviewedActive: rows.filter(row => row.approvalStatus === "approved" && row.lifecycle === "active").length,
        fresh: rows.filter(row => row.approvalStatus === "approved" && row.lifecycle === "active" && row.quoteFresh && row.integrityOk).length },
      executableRanking: [], protectedRanking, groups: rows,
    };
    return { status: 200, body };
  }
  const sizeView = path.match(/^\/catalog\/([^/]+)\/size-view$/);
  if (method === "GET" && sizeView) {
    if (!input.sizeAnalysis || !input.marketSnapshot || !input.sizeView) return { status: 503, body: { error: "Combined market sizing is unavailable." } };
    const address = decodeURIComponent(sizeView[1]!);
    const record = await input.service.get(address);
    if (!record || !isPublicRecord(record)) return { status: 404, body: { error: "Group is not in the reviewed catalog." } };
    const audit = await input.service.approvals(address);
    const approval = [...audit].reverse().find(event => event.newStatus === "approved" && event.fingerprint === record.approvedFingerprint && event.reviewEvidence);
    const review = approval?.reviewEvidence;
    if (!review) return { status: 404, body: { error: "Group review is incomplete." } };
    const snapshot = input.marketSnapshot(address);
    const quote = input.quoteAtBudget?.(record, input.sizeView.budgetMicro, input.nowUnix, input.sizeView.strategy === "yes" ? "yes" : "no") ?? null;
    const market: ScannerMarket = { ...present(record, input.nowUnix, input.service, quote), review, reviewedBy: reviewedBy(approval!), creator: (await input.service.creators(input.nowUnix)).get(record.authority), decisionVersion: record.decisionVersion };
    if (!snapshot || !record.observation || snapshot.group.groupAddress !== address || snapshot.group.slot !== record.observation.slot ||
        snapshot.group.observedAtUnix !== record.observation.observedAtUnix) {
      return { status: 200, body: { market, sizing: null, sizingError: "Market observation is refreshing. A current size is not available yet." } };
    }
    try {
      const sizingResult = await input.sizeAnalysis(address, [input.sizeView.budgetMicro], input.sizeView.slippageBps, input.sizeView.strategy,
        input.sizeView.compare, snapshot);
      if (!sizingResult || typeof sizingResult !== "object" || Array.isArray(sizingResult)) {
        return { status: 502, body: { error: "Sizing response is invalid." } };
      }
      const sizing = sizingResult as ScannerSizing;
      if (sizing.slot !== snapshot.group.slot || sizing.observedAtUnix !== snapshot.group.observedAtUnix ||
          market.slot !== sizing.slot || market.observedAtUnix !== sizing.observedAtUnix || market.quoteValidUntilUnix !== sizing.validUntilUnix) {
        return { status: 409, body: { error: "Market observation changed during sizing. Retry for a coherent quote." } };
      }
      return { status: 200, body: { market, sizing } };
    } catch (error) {
      if (error instanceof CatalogRequestError) return { status: 200, body: { market, sizing: null, sizingError: error.message } };
      throw error;
    }
  }
  if (method === "POST" && path === "/catalog/review-queue") {
    const denied = requireOperator(input);
    if (denied) return denied;
    return { status: 200, body: { groups: await input.service.list() } };
  }
  if (method === "POST" && path === "/catalog/refresh") {
    const denied = requireOperator(input);
    if (denied) return denied;
    try {
      await input.refresh();
      if (input.service.health.tradingSuspended) return { status: 503, body: { ok: false, error: "Catalog refresh unavailable.", catalog: input.service.health } };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { status: 503, body: { ok: false, error: message } };
    }
    return { status: 200, body: { ok: true, catalog: input.service.health } };
  }
  if (method === "POST" && path === "/catalog/register") {
    const denied = requireOperator(input);
    if (denied) return denied;
    const body = asRecord(input.body);
    const groupAddress = stringField(body, "groupAddress");
    const source = stringField(body, "source");
    if (!groupAddress || (source !== "controlled_demo" && source !== "reviewed_external")) {
      return { status: 400, body: { ok: false, error: "groupAddress and source are required" } };
    }
    const record = await input.service.register({
      groupAddress,
      source,
      actor: input.operator ?? "",
      nowUnix: input.nowUnix,
    });
    return { status: 200, body: present(record, input.nowUnix, input.service) };
  }

  const decision = path.match(/^\/catalog\/([^/]+)\/decision$/);
  if (method === "POST" && decision) {
    const denied = requireOperator(input);
    if (denied) return denied;
    const body = asRecord(input.body);
    const status = stringField(body, "status");
    if (status !== "candidate" && status !== "approved" && status !== "suspended") {
      return { status: 400, body: { ok: false, error: "status must be candidate, approved, or suspended" } };
    }
    if (typeof body.decisionVersion !== "number" || !Number.isSafeInteger(body.decisionVersion) || body.decisionVersion < 0 ||
        (typeof body.observedFingerprint !== "string" && body.observedFingerprint !== null)) {
      return { status: 400, body: { ok: false, error: "Review requires the decision version and observed fingerprint." } };
    }
    try {
      const record = await input.service.decide({
        groupAddress: decodeURIComponent(decision[1]!),
        status,
        decisionVersion: body.decisionVersion,
        observedFingerprint: body.observedFingerprint,
        reviewEvidence: body.reviewEvidence,
        rulesNote: stringField(body, "rulesNote") ?? "",
        riskNote: stringField(body, "riskNote") ?? "",
        actor: input.operator ?? "",
        nowUnix: input.nowUnix,
      });
      const audit = await input.service.approvals(record.groupAddress);
      return { status: 200, body: { ...present(record, input.nowUnix, input.service), audit } };
    } catch (error) {
      if (error instanceof CatalogRequestError) return { status: error.status, body: { ok: false, error: error.message } };
      throw error;
    }
  }

  const detail = path.match(/^\/catalog\/([^/]+)$/);
  if (method === "GET" && detail && detail[1] !== "refresh" && detail[1] !== "register") {
    const address = decodeURIComponent(detail[1]!);
    const record = await input.service.get(address);
    if (!record || !isPublicRecord(record)) return { status: 404, body: { ok: false, error: "Group is not in the catalog." } };
    const audit = await input.service.approvals(address);
    const approval = [...audit].reverse().find(event => event.newStatus === "approved" && event.fingerprint === record.approvedFingerprint && event.reviewEvidence);
    const review = approval?.reviewEvidence;
    if (!review) return { status: 404, body: { ok: false, error: "Group review is incomplete." } };
    const budget = input.budgetMicro ?? DEFAULT_BUDGET_MICRO;
    const strategy = input.strategy === "yes" ? "yes" : "no";
    const previous = storedQuote(record);
    const previousMatches = previous?.budgetMicro === budget.toString() &&
      (strategy === "yes" ? previous.strategy === "yes" : previous.strategy === undefined || previous.strategy === "no");
    const quote = previousMatches ? previous : input.quoteAtBudget?.(record, budget, input.nowUnix, strategy) ?? null;
    const body: ScannerMarket = { ...present(record, input.nowUnix, input.service, quote), review, reviewedBy: reviewedBy(approval!), creator: (await input.service.creators(input.nowUnix)).get(record.authority), decisionVersion: record.decisionVersion };
    return { status: 200, body };
  }
  return { status: 404, body: { ok: false } };
}

function isPublicRecord(record: CatalogRecord): boolean {
  return record.approvalStatus === "approved" || (record.approvalStatus === "suspended" && record.approvedFingerprint !== null);
}

function storedQuote(record: CatalogRecord): GroupQuote | null {
  return record.quote && record.observation && record.quote.quotedAtUnix === record.observation.observedAtUnix &&
    record.quote.observationSlot === record.observation.slot ? record.quote : null;
}

function present(record: CatalogRecord, nowUnix: number, service: CatalogService, quote = storedQuote(record)): ScannerRow {
  const decision = service.currentDecision(record, nowUnix);
  const age = quote ? nowUnix - quote.quotedAtUnix : -1;
  const quoteFresh = quote !== null && age >= 0 && age <= SCANNER_MAX_AGE_SECONDS;
  const observation = record.observation;
  const cutoffUnix = decision?.lane === "short_expiry_demo" ? record.endUnix : record.endUnix - REGULAR_CUTOFF_SECONDS;
  const lifecycle: ScannerRow["lifecycle"] = !observation || decision?.reasons.some(reason =>
    ["account_missing", "resolution_inconsistent", "wrong_program", "wrong_collateral", "missing_leg", "duplicate_leg", "leg_count", "leg_group_mismatch", "expiry_inconsistent"].includes(reason)) ? "unavailable" :
    observation.resolved ? observation.winningLeg === UNRESOLVED_WINNING_LEG ? "cancelled" : "resolved" :
    nowUnix >= observation.endUnix ? "resolution_pending" : nowUnix < observation.startUnix ? "pending_start" : "active";
  const priceQuote = quote?.yesPrices ? quote : storedQuote(record);
  const yesPrices = priceQuote?.yesPrices ?? null;
  const priceAge = priceQuote ? nowUnix - priceQuote.quotedAtUnix : -1;
  return {
    groupAddress: record.groupAddress,
    name: record.name,
    authority: record.authority,
    programId: record.programId,
    collateralMint: record.observation?.legs[0]?.collateralMint ?? null,
    source: record.source,
    approvalStatus: record.approvalStatus,
    outcomeLabels: record.outcomeLabels,
    legAddresses: record.legAddresses,
    endUnix: record.endUnix,
    lane: decision?.lane ?? "regular",
    cutoffUnix,
    integrityOk: decision?.integrityOk ?? false,
    executable: false as const,
    reasons: decision?.reasons ?? ["unobserved"],
    observedAtUnix: observation?.observedAtUnix ?? null,
    slot: observation?.slot ?? null,
    lifecycle,
    legsFinalized: observation?.legs.map(leg => leg.resolved) ?? null,
    ...(observation ? { legsWinningSides: observation.legs.map(leg => leg.winningSide ?? null) } : {}),
    winningLeg: lifecycle === "resolved" && observation !== null && observation !== undefined && validLegIndex(observation.winningLeg, observation.legs.length)
      ? observation.winningLeg : null,
    figuresAreLive: priceAge >= 0 && priceAge <= SCANNER_MAX_AGE_SECONDS && decision?.integrityOk === true && lifecycle === "active" && yesPrices !== null,
    simulated: false,
    budgetMicro: quote?.budgetMicro ?? null,
    ...(quote?.strategy ? { strategy: quote.strategy } : {}),
    sizingCoverage: quote?.sizingCoverage ?? null,
    spendMicro: quote?.spendMicro ?? null,
    protectedPayoutMicro: quote?.protectedPayoutMicro ?? null,
    protectedSurplusMicro: quote?.protectedSurplusMicro ?? null,
    optimisticSurplusMicro: quote?.optimisticSurplusMicro ?? null,
    protectedReturnBps: quote?.protectedReturnBps ?? null,
    priceObservedAtUnix: yesPrices ? priceQuote?.quotedAtUnix ?? null : null,
    yesPrices,
    noPrices: yesPrices ? [1 - yesPrices[0], 1 - yesPrices[1], 1 - yesPrices[2]] : null,
    yesPriceSum: priceQuote?.yesPriceSum ?? null,
    drift: priceQuote?.drift ?? null,
    quoteEligible: quote?.eligible ?? false,
    quoteReason: quote ? quote.reason : "quote_unavailable",
    quotedAtUnix: quote?.quotedAtUnix ?? null,
    quoteValidUntilUnix: quote ? Math.min(quote.quotedAtUnix + SCANNER_MAX_AGE_SECONDS, cutoffUnix - 1) : null,
    quoteFresh,
    quoteState: !quote ? "unavailable" : !quoteFresh ? "stale" :
      !decision?.integrityOk || record.approvalStatus !== "approved" || lifecycle !== "active" ? "blocked" :
      quote.protectedSurplusMicro !== null ? "fresh" : "unavailable",
    liquidity: null,
    solFeeLamports: null,
    solFeeNote: quote?.solFeeNote ?? "not measured",
  };
}

function requireOperator(input: {
  operator: string | null;
  isOperator: (publicKey: string) => boolean;
}): CatalogResponse | null {
  if (!input.operator || !input.isOperator(input.operator)) {
    return { status: 403, body: { ok: false, error: "Operator public key is not on the allowlist." } };
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  return {};
}

function stringField(body: Record<string, unknown>, key: string): string | null {
  const value = body[key];
  return typeof value === "string" ? value : null;
}

export type { ApprovalStatus, SourceClassification };
