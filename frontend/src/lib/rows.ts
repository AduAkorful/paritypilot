import { DEFAULT_BUDGET_MICRO, MAX_BUDGET_MICRO, type ScannerRow } from "@paritypilot/domain";
import { percentSeries, signedMusdc, surplusTone } from "@/lib/money";

const reasonText: Record<string, string> = {
  wrong_program: "The program is not the devnet program.",
  wrong_collateral: "The collateral is not devnet mUSDC.",
  leg_count: "This group does not have three legs.",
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
  non_positive_surplus: "Protected surplus is non-positive at this budget.",
  search_incomplete: "The bounded sizing search found no positive protected surplus.",
  missing_quote: "One or more legs have no verified price.",
  quote_unavailable: "A quote is unavailable at this budget.",
  unquotable: "One or more legs could not be quoted.",
};

export function showPrices(row: ScannerRow): boolean {
  return row.yesPrices !== null && (row.quoteState === "fresh" || row.quoteState === "blocked");
}

export function quoteHeld(row: ScannerRow): boolean {
  return row.quoteState === "stale" || row.reasons.includes("stale_snapshot") || row.reasons.includes("regular_cutoff");
}

export function reasonLine(row: ScannerRow): string {
  const code = row.quoteReason ?? row.reasons[0];
  if (code && reasonText[code]) return reasonText[code];
  if (row.quoteState === "stale") return "The quote is older than 5 seconds, so the prices stay hidden.";
  if (row.approvalStatus === "suspended") return "Suspended. There is no quote to size.";
  if (row.protectedSurplusMicro && /^-?\d+$/.test(row.protectedSurplusMicro) && BigInt(row.protectedSurplusMicro) < 0n) {
    return "Protected surplus is negative, so it stays off the ranking.";
  }
  if (row.quoteState === "unavailable") return "There is no quote to size.";
  if (code) return code;
  return "This market is not on the ranking.";
}

export function listFigure(row: ScannerRow): { text: string; tone: string } {
  if (quoteHeld(row)) return { text: "Held", tone: "text-held" };
  if ((row.quoteState === "fresh" || row.quoteState === "blocked") && row.protectedSurplusMicro) {
    const text = signedMusdc(row.protectedSurplusMicro);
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
