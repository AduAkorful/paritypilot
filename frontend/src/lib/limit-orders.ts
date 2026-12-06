import type { OutcomeChoiceView, OutcomeRoute, OutcomeRouteView } from "@paritypilot/domain";

/**
 * A limit order backs one outcome once its price falls to the holder's limit. PREDICT's pools have no order
 * book, so the order lives in this browser: while the app is open it watches the price and, when the price is
 * at or under the limit, buys through the same path as a click on the ticket. Placing the order is the approval,
 * bounded by its amount and its limit.
 */
export type LimitOrderStatus = "open" | "filling" | "filled" | "stopped" | "cancelled" | "expired" | "failed";

export type LimitOrder = {
  id: string; wallet: string; groupAddress: string; marketName: string; leg: number; label: string;
  /** The most each 1.00 of payout may cost, in millionths of a dollar, after fees and price impact. */
  limitPricePpm: string;
  /** What is lost if the outcome does not win and the market resolves normally. Prices are read at this amount. */
  atRiskMicro: string;
  /** Trading on the market ends here; an order still open then expires. */
  endUnix: number;
  /** Fill only once the market's creator has named a result on some market before. A creator with no record keeps the order waiting. */
  settledCreatorOnly?: boolean;
  createdAtMs: number; status: LimitOrderStatus;
  /** Failed attempts to record the position since the order was placed or last matched. */
  attempts: number;
  /** The position the fill recorded. */
  basketId?: string;
  filledPricePpm?: string; filledRoute?: OutcomeRoute; closedAtMs?: number; note?: string;
};

export const LIMIT_ORDER_MAX_OPEN = 5;
export const LIMIT_ORDER_MAX_ATTEMPTS = 3;
export const LIMIT_ORDER_MIN_AT_RISK_MICRO = 1_000_000n;
const PPM = 1_000_000n;

type Available = Extract<OutcomeRouteView, { available: true }>;
const digits = (value: string | null | undefined): bigint | null => value != null && /^[1-9]\d*$/.test(value) ? BigInt(value) : null;

/** Reads "42", "42.5" or "0.5" cents into millionths of a dollar. Null when it is not a price between 0 and 100 cents. */
export function limitFromCents(text: string): bigint | null {
  const match = /^\s*(\d{1,2})(?:\.(\d{1,2}))?\s*$/.exec(text);
  if (!match) return null;
  const ppm = BigInt(match[1]!) * 10_000n + BigInt((match[2] ?? "").padEnd(2, "0")) * 100n;
  return ppm > 0n && ppm < PPM ? ppm : null;
}

export function limitOrderProblem(input: { limitPricePpm: bigint | null; atRiskMicro: bigint | null; maxAtRiskMicro: bigint; openOrders: number }): string | null {
  if (input.limitPricePpm === null) return "Enter a limit price between 0.01¢ and 99.99¢.";
  if (input.atRiskMicro === null || input.atRiskMicro < LIMIT_ORDER_MIN_AT_RISK_MICRO) return "Put at least $1.00 at risk.";
  if (input.atRiskMicro > input.maxAtRiskMicro) return "That is more than this market takes in one position.";
  if (input.openOrders >= LIMIT_ORDER_MAX_OPEN) return `You can have ${LIMIT_ORDER_MAX_OPEN} orders open at once. Cancel one first.`;
  return null;
}

export type LimitMatch = { route: OutcomeRoute; view: Available; pricePpm: bigint };

/**
 * The way to fill an order from one outcome's current prices: the cheaper allowed way, if it costs no more than the
 * limit. Buying YES is allowed only when the market's cancellation rules are confirmed; the prices must have been
 * read at the order's amount.
 */
export function matchLimitOrder(order: Pick<LimitOrder, "leg" | "limitPricePpm" | "atRiskMicro">, choice: OutcomeChoiceView | undefined, directAllowed: boolean): LimitMatch | null {
  const limit = digits(order.limitPricePpm);
  if (!choice || choice.leg !== order.leg || limit === null || choice.comparedAtRiskMicro !== order.atRiskMicro) return null;
  const candidates = (["direct", "indirect"] as const).flatMap(route => {
    const view = choice[route];
    const price = view.available ? digits(view.effectivePricePpm) : null;
    if (!view.available || price === null || (route === "direct" && !directAllowed) || digits(view.spendMicro) === null || digits(view.winPayoutMicro) === null) return [];
    return [{ route, view, pricePpm: price }];
  }).sort((left, right) => (left.pricePpm < right.pricePpm ? -1 : left.pricePpm > right.pricePpm ? 1 : 0));
  const best = candidates[0];
  return best && best.pricePpm <= limit ? best : null;
}

/** Whether the creator's record lets the order fill now. Without the condition every creator does; with it, an unread record does not. */
export const creatorAllowsFill = (order: Pick<LimitOrder, "settledCreatorOnly">, creator: { settled: number } | undefined): boolean =>
  !order.settledCreatorOnly || (creator?.settled ?? 0) > 0;

/** The lowest price either allowed way offers now, for "now 46.3¢" beside an open order. */
export function currentPricePpm(choice: OutcomeChoiceView | undefined, directAllowed: boolean): bigint | null {
  if (!choice) return null;
  const prices = (["direct", "indirect"] as const).flatMap(route => {
    const view = choice[route];
    const price = view.available && (route !== "direct" || directAllowed) ? digits(view.effectivePricePpm) : null;
    return price === null ? [] : [price];
  });
  return prices.length ? prices.reduce((low, price) => (price < low ? price : low)) : null;
}

export const limitOrderStatusWord: Record<LimitOrderStatus, string> = {
  open: "Open", filling: "Buying", filled: "Filled", stopped: "Stopped", cancelled: "Cancelled", expired: "Expired", failed: "Not placed",
};

type State = { orders: readonly LimitOrder[] };
const KEY = "paritypilot.limit-orders.v1";
const KEEP = 40;
const INITIAL: State = { orders: [] };
let state: State = INITIAL;
let restored = false;
const listeners = new Set<() => void>();

function set(orders: readonly LimitOrder[]) {
  state = { orders: orders.slice(0, KEEP) };
  try { localStorage.setItem(KEY, JSON.stringify(state.orders)); } catch { /* Private browsing: orders last until the tab closes. */ }
  listeners.forEach(listener => listener());
}

function valid(value: unknown): value is LimitOrder {
  const order = value as Partial<LimitOrder> | null;
  return !!order && typeof order.id === "string" && typeof order.wallet === "string" && typeof order.groupAddress === "string" && typeof order.marketName === "string" &&
    Number.isSafeInteger(order.leg) && typeof order.label === "string" && digits(order.limitPricePpm) !== null && digits(order.atRiskMicro) !== null &&
    Number.isSafeInteger(order.endUnix) && Number.isSafeInteger(order.createdAtMs) &&
    (order.settledCreatorOnly === undefined || typeof order.settledCreatorOnly === "boolean") && typeof order.status === "string" && order.status in limitOrderStatusWord;
}

const patch = (id: string, change: (order: LimitOrder) => LimitOrder) => set(state.orders.map(order => order.id === id ? change(order) : order));

/** Orders are kept in this browser, beside the Guest wallet that signs for them. */
export const limitOrderStore = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  snapshot: () => state,
  serverSnapshot: (): State => INITIAL,
  /** Reads saved orders once. An order that was mid-buy when the page closed is not resumed: its position says where it stands. */
  restore(nowMs = Date.now()) {
    if (restored || typeof localStorage === "undefined") return;
    restored = true;
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
      if (!Array.isArray(saved)) return;
      set(saved.filter(valid).map(order => order.status === "filling"
        ? { ...order, status: "stopped" as const, closedAtMs: nowMs, note: "The page was closed while this order was buying. Open the position to see where it stands." }
        : { ...order, attempts: Number.isSafeInteger(order.attempts) ? order.attempts : 0 }));
    } catch { /* Unreadable saved orders: start with none. */ }
  },
  place(input: Omit<LimitOrder, "id" | "createdAtMs" | "status" | "attempts">, nowMs = Date.now()): LimitOrder {
    const order: LimitOrder = { ...input, id: crypto.randomUUID(), createdAtMs: nowMs, status: "open", attempts: 0 };
    set([order, ...state.orders]);
    return order;
  },
  cancel(id: string, nowMs = Date.now()) { patch(id, order => order.status === "open" ? { ...order, status: "cancelled", closedAtMs: nowMs } : order); },
  expire(id: string, note: string, nowMs = Date.now()) { patch(id, order => order.status === "open" ? { ...order, status: "expired", closedAtMs: nowMs, note } : order); },
  /** A match could not be recorded. After a few tries the order is closed instead of asking the server forever. */
  attemptFailed(id: string, note: string, nowMs = Date.now()) {
    patch(id, order => order.status !== "open" ? order : order.attempts + 1 >= LIMIT_ORDER_MAX_ATTEMPTS
      ? { ...order, status: "failed", attempts: order.attempts + 1, closedAtMs: nowMs, note }
      : { ...order, attempts: order.attempts + 1, note });
  },
  filling(id: string, basketId: string, route: OutcomeRoute, pricePpm: string) {
    patch(id, order => ({ ...order, status: "filling", basketId, filledRoute: route, filledPricePpm: pricePpm, note: undefined }));
  },
  filled(id: string, nowMs = Date.now()) { patch(id, order => ({ ...order, status: "filled", closedAtMs: nowMs })); },
  stopped(id: string, note: string, nowMs = Date.now()) { patch(id, order => ({ ...order, status: "stopped", closedAtMs: nowMs, note })); },
  remove(id: string) { set(state.orders.filter(order => order.id !== id || order.status === "open" || order.status === "filling")); },
};
