import { DEFAULT_BUDGET_MICRO, MAX_BUDGET_MICRO, type ScannerRow } from "@paritypilot/domain";
import { collateralAmount, percentSeries, signedUsdMicro, surplusTone } from "@/lib/money";

const reasonText: Record<string, string> = {
  wrong_program: "This market is not on the reviewed Devnet program.",
  wrong_collateral: "This market does not use Devnet test USDC.",
  leg_count: "This group does not have between two and eight outcomes.",
  duplicate_leg: "A leg is repeated.",
  missing_leg: "A leg is missing.",
  leg_group_mismatch: "A leg does not belong to this group.",
  expiry_inconsistent: "The legs do not share one expiry.",
  lifecycle_closed: "The market is closed.",
  resolution_inconsistent: "The resolution does not agree across the legs.",
  pending_start: "Trading has not started.",
  regular_cutoff: "The regular cutoff has passed.",
  stale_snapshot: "The chain snapshot is older than 15 seconds.",
  structure_changed: "The market structure changed.",
  account_missing: "A required account is missing.",
  unobserved: "This group has not been observed.",
  quote_unvalidated: "The quote is not validated.",
  unapproved: "This group is not approved.",
  suspended: "Suspended. There is no quote to size.",
  chain_halted: "Catalog reads are halted.",
  non_positive_surplus: "No profitable basket at this budget right now \u2014 try a different size.",
  search_incomplete: "No profitable basket at this budget right now \u2014 try a different size.",
  missing_quote: "One or more legs have no verified price.",
  quote_unavailable: "A quote is unavailable at this budget.",
  unquotable: "One or more legs could not be quoted.",
};

/** A short plain phrase for why an amount has no quote; never the internal code. */
export function quoteReasonLabel(code: string | null | undefined): string {
  if (code === "non_positive_surplus" || code === "search_incomplete") return "No profit at this amount";
  return (code && reasonText[code]) || "Unavailable";
}

export function showPrices(row: ScannerRow): boolean {
  return row.yesPrices !== null;
}

export function quoteHeld(row: ScannerRow): boolean {
  return row.quoteState === "stale" || row.reasons.includes("stale_snapshot") || row.reasons.includes("regular_cutoff");
}

export function reasonLine(row: ScannerRow): string {
  const code = row.quoteReason ?? row.reasons[0];
  if (code && reasonText[code]) return reasonText[code];
  if (row.quoteState === "stale") return "Showing the last price received.";
  if (row.approvalStatus === "suspended") return "Suspended. There is no quote to size.";
  if (row.protectedSurplusMicro && /^-?\d+$/.test(row.protectedSurplusMicro) && BigInt(row.protectedSurplusMicro) < 0n) {
    return "No profitable basket at this budget right now \u2014 try a different size.";
  }
  if (row.quoteState === "unavailable") return "There is no quote to size.";
  if (code) return code;
  return "This market is not on the ranking.";
}

export function listFigure(row: ScannerRow): { text: string; tone: string } {
  if (quoteHeld(row)) return { text: "Held", tone: "text-held" };
  if ((row.quoteState === "fresh" || row.quoteState === "blocked") && row.protectedSurplusMicro) {
    const text = signedUsdMicro(row.protectedSurplusMicro);
    if (text) return { text, tone: surplusTone(row.protectedSurplusMicro) };
  }
  return { text: "—", tone: "" };
}

export function linePrices(row: ScannerRow): number[] | null {
  if (!row.yesPrices) return null;
  if (!showPrices(row) && !quoteHeld(row)) return null;
  return percentSeries(row.yesPrices);
}

export function readBudget(text: string): { ok: true; micro: bigint } | { ok: false; reason: "empty" | "format" | "decimals" | "zero" | "minimum" | "cap" } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return { ok: false, reason: "format" };
  const [whole, fraction = ""] = trimmed.split(".");
  if (fraction.length > 6) return { ok: false, reason: "decimals" };
  const micro = BigInt(whole ?? "0") * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
  if (micro === 0n) return { ok: false, reason: "zero" };
  if (micro < 3n) return { ok: false, reason: "minimum" };
  if (micro > MAX_BUDGET_MICRO) return { ok: false, reason: "cap" };
  return { ok: true, micro };
}

export function safeFrom(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || value.includes("..")) return "/scanner";
  try {
    const url = new URL(value, "http://127.0.0.1");
    if (url.origin !== "http://127.0.0.1") return "/scanner";
    return `${url.pathname}${url.search}`;
  } catch {
    return "/scanner";
  }
}

export function routeBudget(value: string | null): bigint {
  if (!value || !/^[0-9]{1,9}$/.test(value)) return DEFAULT_BUDGET_MICRO;
  const amount = BigInt(value);
  return amount >= 3n && amount <= MAX_BUDGET_MICRO ? amount : DEFAULT_BUDGET_MICRO;
}

export type BudgetProblem = Exclude<ReturnType<typeof readBudget>, { ok: true }>["reason"];

/** Plain-language reason for a rejected budget. The ceiling is a deliberate product limit, stated neutrally. */
export function budgetMessage(reason: BudgetProblem): string {
  switch (reason) {
    case "empty": return "Enter an amount.";
    case "format": return "Enter a number, for example 25 or 12.50.";
    case "decimals": return "Use at most six decimal places.";
    case "zero": return "Enter an amount above zero.";
    case "minimum": return "Enter at least $0.000003.";
    case "cap": return `Baskets are limited to $${collateralAmount(MAX_BUDGET_MICRO)} on Devnet for now.`;
  }
}

/** Editable text for a budget input; never goes through floating point. */
export function budgetInputText(micro: bigint | string | null | undefined): string {
  const text = collateralAmount(micro ?? null, true);
  if (text === null) return "";
  return text.replace(/\.?0+$/, "") || "0";
}
