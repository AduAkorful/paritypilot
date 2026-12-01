/** A successful simulation is comparable only with explicit identity, slots and state evidence. */
export function classifyQuoteSimulation(input: { quoteMicro: string; actualMicro: string | null; minimumMicro: string; quoteSlot: number; simulationSlot: number | null; marketUnchanged: boolean; error: unknown | null; quoteAgeSeconds: number; maxAgeSeconds: number }) {
 if (input.error !== null || input.actualMicro === null || input.simulationSlot === null) return { status: "simulation_failed" as const, signedGapPpb: null };
 if (!Number.isSafeInteger(input.quoteAgeSeconds) || input.quoteAgeSeconds < 0 || input.quoteAgeSeconds > input.maxAgeSeconds) return { status: "stale_quote" as const, signedGapPpb: null };
 if (!Number.isSafeInteger(input.quoteSlot) || !Number.isSafeInteger(input.simulationSlot) || input.simulationSlot < input.quoteSlot || !input.marketUnchanged) return { status: "state_changed_or_invalid" as const, signedGapPpb: null };
 if (!/^\d+$/.test(input.quoteMicro) || !/^\d+$/.test(input.actualMicro) || !/^\d+$/.test(input.minimumMicro)) throw Error("Invalid micro-unit quote evidence");
 const quote=BigInt(input.quoteMicro), actual=BigInt(input.actualMicro), floor=BigInt(input.minimumMicro);
 if (quote===0n || actual<floor) throw Error("Simulation output does not satisfy its quote floor");
 return { status: input.simulationSlot===input.quoteSlot ? "same_bank" as const : "unchanged_market_cross_bank" as const, signedGapPpb: ((actual-quote)*1_000_000_000n/quote).toString() };
}
