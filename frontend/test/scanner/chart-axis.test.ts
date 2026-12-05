import assert from "node:assert/strict";
import test from "node:test";
import { compressedTimeAxis, durationLabel, niceTicks, valueRuns } from "../../src/lib/chart-axis";

const at = (observedAtUnix: number, breakBefore = false) => ({ observedAtUnix, breakBefore });

test("unrecorded time is cut out of the axis and recorded time shares the width", () => {
  // Ten minutes recorded, a four-hour hole, then twenty minutes recorded.
  const points = [at(0, true), at(300), at(600), at(15_000, true), at(15_600), at(16_200)];
  const axis = compressedTimeAxis(points, 0, 600);
  assert.equal(axis.stretches.length, 2);
  assert.deepEqual(axis.cuts.map(cut => cut.seconds), [14_400]);
  const [first, second] = axis.stretches;
  // The hole takes a few pixels, not four hours' worth, and the longer stretch is about twice as wide.
  assert.ok(second!.x0 - first!.x1 < 12);
  assert.ok(Math.abs((second!.x1 - second!.x0) / (first!.x1 - first!.x0) - 2) < 0.1);
  assert.ok(axis.xs.every((x, index) => index === 0 || x > axis.xs[index - 1]!));
  assert.ok(axis.xs[0]! >= 0 && axis.xs.at(-1)! <= 600);
  // No reading sits inside the cut.
  assert.ok(axis.xs[2]! <= first!.x1 && axis.xs[3]! >= second!.x0);
});

test("a single reading keeps its own place and time marks never crowd", () => {
  const axis = compressedTimeAxis([at(0, true), at(900, true), at(1800, true), at(1860), at(9000)], 0, 400);
  assert.equal(axis.stretches.length, 3);
  assert.ok(axis.xs[1]! > axis.xs[0]! && axis.xs[2]! > axis.xs[1]!);
  assert.ok(axis.ticks.length >= 1);
  assert.ok(axis.ticks.every((tick, index) => index === 0 || tick.x - axis.ticks[index - 1]!.x >= 68));
  assert.deepEqual(compressedTimeAxis([], 0, 400).xs, []);
  assert.equal(compressedTimeAxis([at(5, true)], 0, 400).xs.length, 1);
});

test("gridlines are round values that cover the readings", () => {
  assert.deepEqual(niceTicks(0, 44.4, 4), [0, 20, 40, 60]);
  assert.deepEqual(niceTicks(0, 2.163897, 4), [0, 1, 2, 3]);
  assert.deepEqual(niceTicks(-0.4, 1.1, 4), [-0.5, 0, 0.5, 1, 1.5]);
  const flat = niceTicks(3, 3, 4);
  assert.ok(flat[0]! <= 3 && flat.at(-1)! >= 3 && flat.length >= 2);
});

test("a line never crosses a missing value or a break in the record", () => {
  const points = [at(0, true), at(60), at(120), at(5000, true), at(5060), at(5120)];
  assert.deepEqual(valueRuns([1, 1, null, 2, 2, 2], points), [[0, 1], [3, 4, 5]]);
  assert.deepEqual(valueRuns([1, null, 1, 1, null, 2], points), [[0], [2], [3], [5]]);
});

test("the length of a hole is named in plain units", () => {
  assert.equal(durationLabel(13_723), "3h 49m");
  assert.equal(durationLabel(1800), "30m");
  assert.equal(durationLabel(7200), "2h");
  assert.equal(durationLabel(100_800), "1d 4h");
});
