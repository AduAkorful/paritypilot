import assert from "node:assert/strict";
import test from "node:test";
import { paritySpark, rankParity, summarizeBasketEffects, signedDriftPpm, summarizeParityWindow, type MarketHistoryPoint, type ParityMarket } from "../src/index.js";

const point = (observedAtUnix: number, patch: Partial<MarketHistoryPoint> = {}): MarketHistoryPoint => ({
  groupAddress: "g", outcomeLabels: ["A", "B", "C"], legAddresses: ["a", "b", "c"], observedAtUnix, slot: String(observedAtUnix),
  fingerprint: "f", source: "controlled_demo", approvalStatus: "approved", reviewed: true, reasons: [], yesPrices: [0.4, 0.3, 0.3],
  quote: { budgetMicro: "10000000", protectedSurplusMicro: "-5", optimisticSurplusMicro: "5", eligible: false, reason: "non_positive_surplus" }, ...patch,
});

test("drift is the YES sum's distance from 100% in ppm", () => {
  assert.equal(signedDriftPpm([0.4, 0.3, 0.3]), 0);
  assert.equal(signedDriftPpm([0.36, 0.34, 0.34]), 40_000);
  assert.equal(signedDriftPpm([0.3, 0.3, 0.3]), -100_000);
});

test("a window reports gap size, direction and how often a basket was profitable", () => {
  const positive = { budgetMicro: "10000000", protectedSurplusMicro: "120000", optimisticSurplusMicro: "300000", eligible: true, reason: null };
  const points = [
    point(100),
    point(115, { yesPrices: [0.4, 0.35, 0.35], quote: positive }),
    point(130, { yesPrices: [0.3, 0.3, 0.3] }),
    point(145, { yesPrices: null, quote: null }),
    // Only the YES side is profitable here; it still counts once.
    point(160, { yesQuotes: [{ ...positive, budgetMicro: "10000000" }] }),
    // Other budgets do not change the reference-budget share.
    point(175, { quote: null, presetQuotes: [{ ...positive, budgetMicro: "25000000" }] }),
  ];
  const window = summarizeParityWindow(points, "10000000", true);
  assert.equal(window.samples, 6);
  assert.equal(window.pricedSamples, 5);
  assert.equal(window.maxAbsoluteDriftPpm, 100_000);
  assert.equal(window.meanAbsoluteDriftPpm, 40_000);
  assert.equal(window.withinOnePercentShare, 3 / 5);
  assert.equal(window.overroundShare, 1 / 5);
  assert.equal(window.underroundShare, 1 / 5);
  assert.equal(window.quotedSamples, 4);
  assert.equal(window.positiveBasketShare, 2 / 4);
  assert.equal(window.truncated, true);
  assert.equal(window.firstObservedUnix, 100);
  assert.equal(window.lastObservedUnix, 175);
});

test("an empty window has no shares rather than zero shares", () => {
  const window = summarizeParityWindow([], "10000000");
  assert.equal(window.meanAbsoluteDriftPpm, null);
  assert.equal(window.positiveBasketShare, null);
  assert.equal(window.withinOnePercentShare, null);
});

test("the spark keeps gaps as nulls and uses the last point in each bucket", () => {
  const series = paritySpark([point(10, { yesPrices: [0.5, 0.3, 0.3] }), point(20), point(70, { yesPrices: null })], 100, 100, 4);
  assert.deepEqual(series, [
    { atUnix: 25, driftPpm: 0 },
    { atUnix: 50, driftPpm: null },
    { atUnix: 75, driftPpm: null },
    { atUnix: 100, driftPpm: null },
  ]);
  assert.throws(() => paritySpark([], 100, 100, 1));
});

test("open markets rank first by live gap, then closed markets by recent average", () => {
  const empty = summarizeParityWindow([], "10000000");
  const market = (groupAddress: string, open: boolean, current: number | null, mean: number | null): ParityMarket => ({
    groupAddress, name: groupAddress, source: "controlled_demo", outcomeLabels: ["A", "B", "C"], endUnix: 0, open,
    current: current === null ? null : { observedAtUnix: 1, driftPpm: current },
    windows: { "24h": { ...empty, meanAbsoluteDriftPpm: mean }, "7d": empty }, spark: [],
  });
  const ranked = rankParity([market("closed-wide", false, null, 90_000), market("open-small", true, 5_000, 1), market("open-wide", true, -30_000, 1), market("open-unpriced", true, null, 80_000), market("closed-narrow", false, null, 10_000)]);
  assert.deepEqual(ranked.map(item => item.groupAddress), ["open-wide", "open-small", "open-unpriced", "closed-wide", "closed-narrow"]);
});

test("the before and after headline averages only markets that have both sides recorded", () => {
  const effect = (before: number, after: number, buys: number) => ({ basketEffect: { buys, before: { observedAtUnix: 1, driftPpm: before }, after: { observedAtUnix: 2, driftPpm: after } } });
  assert.equal(summarizeBasketEffects([{ basketEffect: null }, {}]), null);
  assert.deepEqual(summarizeBasketEffects([effect(400_000, 200_000, 9), effect(-100_000, 20_000, 3), { basketEffect: null }]),
    { markets: 2, buys: 12, beforePpm: 250_000, afterPpm: 110_000 });
});
