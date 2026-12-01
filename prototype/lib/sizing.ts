/** Catalog budget and the size cap, in mUSDC micro-units. */

export const MICRO = 1_000_000n;
export const CATALOG_BUDGET = 10_000_000n;
export const SIZE_CAP = 100_000_000n;
export const PRESETS = [5_000_000n, 10_000_000n, 25_000_000n] as const;

const HARBOUR = [
  { name: "North", spend: 3_400_000n, fee: 34_000n, expected: 5_450_000n, minimum: 5_300_000n },
  { name: "East", spend: 3_300_000n, fee: 33_000n, expected: 5_400_000n, minimum: 5_250_000n },
  { name: "West", spend: 3_300_000n, fee: 33_000n, expected: 5_350_000n, minimum: 5_200_000n },
] as const;

function scale(part: bigint, budget: bigint) {
  return (part * budget) / CATALOG_BUDGET;
}

export function formatMicro(value: bigint, sign: "plus" | "plain" = "plain") {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / MICRO;
  const frac = (abs % MICRO).toString().padStart(6, "0");
  const body = `${whole.toString()}.${frac}`;
  if (negative) return `\u2212${body}`;
  if (sign === "plus") return `+${body}`;
  return body;
}

export type SizeInput =
  | { ok: true; micro: bigint }
  | { ok: false; reason: "empty" | "format" | "decimals" | "zero" | "cap" };

export function readSize(input: string): SizeInput {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return { ok: false, reason: "format" };
  const [wholeRaw, frac = ""] = trimmed.split(".");
  if (frac.length > 6) return { ok: false, reason: "decimals" };
  const whole = wholeRaw.replace(/^0+(?=\d)/, "") || "0";
  const micro = BigInt(whole) * MICRO + BigInt(frac.padEnd(6, "0"));
  if (micro <= 0n) return { ok: false, reason: "zero" };
  if (micro > SIZE_CAP) return { ok: false, reason: "cap" };
  return { ok: true, micro };
}

export function harbourAt(budget: bigint) {
  const rows = HARBOUR.map((leg) => ({
    name: leg.name,
    spend: scale(leg.spend, budget),
    fee: scale(leg.fee, budget),
    expected: scale(leg.expected, budget),
    minimum: scale(leg.minimum, budget),
  }));
  const sum = (pick: (row: (typeof rows)[number]) => bigint) => rows.reduce((total, row) => total + pick(row), 0n);
  const max = (pick: (row: (typeof rows)[number]) => bigint) =>
    rows.reduce((best, row) => {
      const value = pick(row);
      return value > best ? value : best;
    }, 0n);
  const minimumSum = sum((row) => row.minimum);
  const expectedSum = sum((row) => row.expected);
  const protectedPayout = minimumSum - max((row) => row.minimum);
  const optimisticPayout = expectedSum - max((row) => row.expected);
  const protectedSurplus = protectedPayout - budget;
  return {
    rows,
    spend: sum((row) => row.spend),
    fees: sum((row) => row.fee),
    protectedPayout,
    protected: protectedSurplus,
    optimisticPayout,
    optimistic: optimisticPayout - budget,
    cancellation: minimumSum,
    bps: (protectedSurplus * 10_000n) / budget,
  };
}

/** Inland stores a surplus only. Leg floors are not on the record. */
export function inlandAt(budget: bigint) {
  return {
    protected: scale(-400_000n, budget),
    optimistic: scale(50_000n, budget),
  };
}
