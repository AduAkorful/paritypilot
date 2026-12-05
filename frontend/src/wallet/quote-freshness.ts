/** Times are whole Unix seconds; the final valid second is inclusive. */
/** `maxWindow` is five seconds for anything a trade relies on; the Markets board passes its longer display window. */
export function quoteFreshness(observedAt: number | undefined, validUntil: number | undefined, now: number, maxWindow = 5): "fresh" | "expiring" | "expired" | "invalid" {
  if (!Number.isSafeInteger(observedAt) || !Number.isSafeInteger(validUntil) || !Number.isSafeInteger(now) || validUntil! < observedAt! || validUntil! - observedAt! > maxWindow || now < observedAt!) return "invalid";
  if (now > validUntil!) return "expired";
  return validUntil! - now <= 2 ? "expiring" : "fresh";
}
