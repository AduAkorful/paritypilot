import { AUTOMATIC_BASKET_LIMIT_MICRO, type ScannerRow } from "@paritypilot/domain";

/**
 * Auto-pilot buys a qualifying basket without a click, while this tab is open, for a wallet that signs
 * inside the page. It decides what to buy here and then hands the basket to the same run that a click on the
 * ticket starts, so every buy still gets a fresh price, its own minimum and the server's checks.
 */
export type AutopilotSide = "no" | "yes" | "both";
export type AutopilotMarkets = "all" | "reviewed" | "settled_creators";

export type AutopilotSettings = {
  side: AutopilotSide;
  /** The most one basket may spend, in micro-units. Quotes are read at this amount. */
  basketBudgetMicro: string;
  /** The most auto-pilot may commit between being turned on and turned off. */
  totalBudgetMicro: string;
  /** The most it may commit to one market in that time. */
  marketBudgetMicro: string;
  minProfitMicro: string;
  markets: AutopilotMarkets;
  /** A cancelled market pays a YES basket nothing; YES baskets are bought only once the holder accepts that. */
  acceptYesCancellation: boolean;
};

/** Baskets that stop or fail in a row before auto-pilot turns itself off. */
export const AUTOPILOT_MAX_FAILURES = 3;

export const AUTOPILOT_DEFAULTS: AutopilotSettings = {
  side: "no", basketBudgetMicro: "10000000", totalBudgetMicro: "30000000", marketBudgetMicro: "10000000",
  minProfitMicro: "10000", markets: "all", acceptYesCancellation: false,
};

/** What has been committed since auto-pilot was turned on. A running basket counts at its full budget. */
export type AutopilotLedger = { committedMicro: bigint; byMarket: Readonly<Record<string, bigint>> };
export const EMPTY_LEDGER: AutopilotLedger = { committedMicro: 0n, byMarket: {} };

export type AutopilotSkip = "side_not_accepted" | "not_reviewed" | "creator_unsettled" | "basket_limit" | "market_budget" | "total_budget" | "funds";
export type AutopilotCandidate = { groupAddress: string; name: string; side: "yes" | "no"; budgetMicro: bigint; profitMicro: bigint };
export type AutopilotPick = {
  buy: AutopilotCandidate | null;
  /** Baskets that met the minimum profit but were held back by a filter or a cap. */
  skipped: Array<AutopilotCandidate & { reason: AutopilotSkip }>;
};

export const autopilotSkipWords: Record<AutopilotSkip, string> = {
  side_not_accepted: "YES baskets are off until you accept that a cancelled market pays them nothing",
  not_reviewed: "the market was listed automatically and you chose reviewed markets only",
  creator_unsettled: "its creator has not settled a market yet",
  basket_limit: "the basket budget is above the limit for automatically listed markets",
  market_budget: "it would pass your budget for one market",
  total_budget: "it would pass your total budget",
  funds: "the wallet does not hold enough test USDC",
};

const micro = (value: string | null | undefined): bigint | null => value != null && /^-?\d+$/.test(value) ? BigInt(value) : null;

/** Settings are usable when every amount is positive and the caps are at least one basket. */
export function autopilotSettingsProblem(settings: AutopilotSettings): string | null {
  const basket = micro(settings.basketBudgetMicro), total = micro(settings.totalBudgetMicro), market = micro(settings.marketBudgetMicro), profit = micro(settings.minProfitMicro);
  if (basket === null || basket <= 0n) return "Enter a basket budget above zero.";
  if (profit === null || profit <= 0n) return "Enter a minimum profit above zero.";
  if (profit >= basket) return "The minimum profit has to be below the basket budget.";
  if (market === null || market < basket) return "The budget for one market has to be at least the basket budget.";
  if (total === null || total < basket) return "The total budget has to be at least the basket budget.";
  return null;
}

/**
 * Chooses the basket to buy now: the highest minimum profit among current, eligible quotes that pass every
 * filter and cap. Rows must have been quoted at the basket budget; `current` says whether a quote is still fresh.
 */
export function pickBasket(input: {
  settings: AutopilotSettings; ledger: AutopilotLedger; rows: readonly ScannerRow[];
  current: (row: ScannerRow) => boolean; walletMicro: bigint | null;
}): AutopilotPick {
  const { settings, ledger } = input;
  const pick: AutopilotPick = { buy: null, skipped: [] };
  const basket = micro(settings.basketBudgetMicro), minimum = micro(settings.minProfitMicro);
  const total = micro(settings.totalBudgetMicro), perMarket = micro(settings.marketBudgetMicro);
  if (autopilotSettingsProblem(settings) !== null || basket === null || minimum === null || total === null || perMarket === null) return pick;
  for (const row of input.rows) {
    const side = row.strategy ?? "no";
    if (settings.side !== "both" && settings.side !== side) continue;
    const profit = micro(row.protectedSurplusMicro);
    if (row.lifecycle !== "active" || row.approvalStatus !== "approved" || !row.integrityOk || !row.quoteEligible || row.budgetMicro !== basket.toString() ||
        profit === null || profit < minimum || !input.current(row)) continue;
    const candidate: AutopilotCandidate = { groupAddress: row.groupAddress, name: row.name, side, budgetMicro: basket, profitMicro: profit };
    const reason: AutopilotSkip | null =
      side === "yes" && !settings.acceptYesCancellation ? "side_not_accepted"
      : settings.markets === "reviewed" && row.reviewedBy !== "operator" ? "not_reviewed"
      : settings.markets === "settled_creators" && !((row.creator?.settled ?? 0) > 0) ? "creator_unsettled"
      : row.reviewedBy === "automatic" && basket > AUTOMATIC_BASKET_LIMIT_MICRO ? "basket_limit"
      : (ledger.byMarket[row.groupAddress] ?? 0n) + basket > perMarket ? "market_budget"
      : ledger.committedMicro + basket > total ? "total_budget"
      : input.walletMicro !== null && input.walletMicro < basket ? "funds"
      : null;
    if (reason) pick.skipped.push({ ...candidate, reason });
    else if (!pick.buy || profit > pick.buy.profitMicro) pick.buy = candidate;
  }
  return pick;
}

/** Commits `amount` to a market; a negative amount releases what a basket did not spend. */
export function commit(ledger: AutopilotLedger, groupAddress: string, amount: bigint): AutopilotLedger {
  const market = (ledger.byMarket[groupAddress] ?? 0n) + amount;
  return { committedMicro: ledger.committedMicro + amount < 0n ? 0n : ledger.committedMicro + amount, byMarket: { ...ledger.byMarket, [groupAddress]: market < 0n ? 0n : market } };
}

export type AutopilotLogKind = "on" | "off" | "started" | "bought" | "skipped" | "stopped" | "problem" | "order";
export type AutopilotLogEntry = { atMs: number; kind: AutopilotLogKind; text: string; href?: string };
export type AutopilotRunning = {
  basketId: string; groupAddress: string; name: string; side: "yes" | "no"; budgetMicro: string; wallet: string;
  /** Set when the run fills a limit order: one outcome, outside auto-pilot's budgets and its failure count. */
  order?: { id: string; label: string };
};

type State = {
  on: boolean; settings: AutopilotSettings; ledger: AutopilotLedger; running: AutopilotRunning | null;
  failures: number; log: readonly AutopilotLogEntry[];
};

const SETTINGS_KEY = "paritypilot.autopilot.settings";
const LOG_KEY = "paritypilot.autopilot.log";
const LOG_LIMIT = 100;
const INITIAL: State = { on: false, settings: AUTOPILOT_DEFAULTS, ledger: EMPTY_LEDGER, running: null, failures: 0, log: [] };
let state: State = INITIAL;
let restored = false;
const listeners = new Set<() => void>();
const set = (next: State) => { state = next; listeners.forEach(listener => listener()); };

function store(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Private browsing: the session still works. */ }
}

/**
 * Settings and the log are kept in this browser. Whether auto-pilot is on is kept in memory only, like the
 * approval it relies on: a reload or a closed tab turns it off.
 */
export const autopilotStore = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  snapshot: () => state,
  serverSnapshot: (): State => INITIAL,
  /** Reads saved settings and the log once, after the page has loaded in a browser. */
  restore() {
    if (restored || typeof localStorage === "undefined") return;
    restored = true;
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null") as Partial<AutopilotSettings> | null;
      const log = JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]") as AutopilotLogEntry[];
      const settings = { ...AUTOPILOT_DEFAULTS, ...(saved ?? {}) };
      set({ ...state, settings: autopilotSettingsProblem(settings) === null ? settings : AUTOPILOT_DEFAULTS, log: Array.isArray(log) ? log.slice(0, LOG_LIMIT) : [] });
    } catch { /* Unreadable saved state: start from the defaults. */ }
  },
  save(settings: AutopilotSettings) {
    store(SETTINGS_KEY, settings);
    set({ ...state, settings });
  },
  log(kind: AutopilotLogKind, text: string, href?: string, nowMs = Date.now()) {
    const log = [{ atMs: nowMs, kind, text, ...(href ? { href } : {}) }, ...state.log].slice(0, LOG_LIMIT);
    store(LOG_KEY, log);
    set({ ...state, log });
  },
  clearLog() { store(LOG_KEY, []); set({ ...state, log: [] }); },
  turnOn() { if (!state.on) set({ ...state, on: true, ledger: EMPTY_LEDGER, failures: 0 }); },
  turnOff() { if (state.on) set({ ...state, on: false }); },
  /** Takes the one run slot. False when another run already holds it. */
  begin(running: AutopilotRunning): boolean {
    if (state.running) return false;
    set({ ...state, running, ledger: running.order ? state.ledger : commit(state.ledger, running.groupAddress, BigInt(running.budgetMicro)) });
    return true;
  },
  /** Ends the running basket. `spentMicro` replaces the budget held for it when the amount is known. */
  end(outcome: "bought" | "stopped", spentMicro: bigint | null) {
    const running = state.running;
    if (!running) return;
    if (running.order) { set({ ...state, running: null }); return; }
    const ledger = spentMicro === null ? state.ledger : commit(state.ledger, running.groupAddress, spentMicro - BigInt(running.budgetMicro));
    set({ ...state, running: null, ledger, failures: outcome === "bought" ? 0 : state.failures + 1 });
  },
  fail() { set({ ...state, failures: state.failures + 1 }); },
};
