function scaled(raw: string, decimals: number, minFraction: number): string | null {
  if (!/^-?\d+$/.test(raw)) return null;
  const negative = raw.startsWith("-");
  const digits = (negative ? raw.slice(1) : raw).replace(/^0+(?=\d)/, "");
  const padded = digits.padStart(decimals + 1, "0");
  const whole = padded.slice(0, -decimals);
  let fraction = padded.slice(-decimals);
  while (fraction.length > minFraction && fraction.endsWith("0")) fraction = fraction.slice(0, -1);
  const body = `${whole}.${fraction}`;
  return negative ? `\u2212${body}` : body;
}

export function musdc(value: string | bigint | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return scaled(typeof value === "bigint" ? value.toString() : value, 6, 6);
}

export function signedMusdc(value: string | null | undefined): string | null {
  const text = musdc(value);
  if (!text || text.startsWith("\u2212") || text.startsWith("-")) return text;
  if (value === "0") return text;
  return `+${text}`;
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
