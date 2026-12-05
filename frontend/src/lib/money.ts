function scaled(raw: string, decimals: number, minFraction: number): string | null {
  if (!/^-?\d+$/.test(raw)) return null;
  const negative = raw.startsWith("-");
  const digits = (negative ? raw.slice(1) : raw).replace(/^0+(?=\d)/, "");
  const padded = digits.padStart(decimals + 1, "0");
  const whole = padded.slice(0, -decimals);
  let fraction = padded.slice(-decimals);
  while (fraction.length > minFraction && fraction.endsWith("0")) fraction = fraction.slice(0, -1);
  const body = `${whole}.${fraction}`;
  return negative ? `−${body}` : body;
}

/** Names the Devnet collateral in prose. Amounts themselves are written with a dollar sign: one test USDC is shown as $1.00. */
export const COLLATERAL_UNIT = "test USDC";

/** Bare collateral number (no symbol) for inputs, whose field already shows the dollar sign. */
export function collateralAmount(value: string | bigint | null | undefined, exact = false): string | null {
  if (value === null || value === undefined) return null;
  const raw = typeof value === "bigint" ? value.toString() : value;
  return scaled(raw, 6, exact ? 6 : 2);
}

/** Display collateral micro-units as dollars, e.g. "25000000" → "$25.00". The underlying amount is not changed. */
export function usdMicro(value: string | bigint | null | undefined, exact = false): string | null {
  const body = collateralAmount(value, exact);
  if (body === null) return null;
  return body.startsWith("−") ? `−$${body.slice(1)}` : `$${body}`;
}

export function signedUsdMicro(value: string | null | undefined, exact = false): string | null {
  if (value === null || value === undefined || !/^-?\d+$/.test(value)) return null;
  const amount = BigInt(value);
  const formatted = usdMicro(amount < 0n ? -amount : amount, exact);
  if (formatted === null) return null;
  if (amount < 0n) return `−${formatted}`;
  if (amount === 0n) return formatted;
  return `+${formatted}`;
}

/** Outcome-share quantities use six decimals onchain but are counts, not money. */
export function shares(value: string | bigint | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return scaled(typeof value === "bigint" ? value.toString() : value, 6, 2);
}

export function surplusTone(value: string | null | undefined): "text-surplus" | "text-short" | "" {
  if (!value || !/^-?\d+$/.test(value)) return "";
  const amount = BigInt(value);
  if (amount > 0n) return "text-surplus";
  if (amount < 0n) return "text-short";
  return "";
}

export function sol(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return scaled(value, 9, 6);
}

export function yesPercent(price: number): string | null {
  if (!Number.isFinite(price) || price < 0 || price > 1) return null;
  const percent = Math.round(price * 1_000_000) / 10_000;
  return percent.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

export function percentSeries(prices: readonly number[]): number[] | null {
  if (prices.length === 0 || prices.some((price) => !Number.isFinite(price) || price < 0 || price > 1)) return null;
  return prices.map((price) => Math.round(price * 1_000_000) / 10_000);
}

