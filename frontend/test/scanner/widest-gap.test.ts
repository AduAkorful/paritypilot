import assert from "node:assert/strict";
import test from "node:test";
import { widestGap } from "../../src/lib/board-order";

const row = (name: string, lifecycle: "active" | "resolved", yesPrices: [number, number, number] | null) => ({ name, lifecycle, yesPrices });

test("the widest gap is the open, fully priced market furthest from 100% on either side", () => {
  const rows = [row("over", "active", [0.4, 0.35, 0.3]), row("under", "active", [0.3, 0.3, 0.3]), row("closed", "resolved", [0.9, 0.9, 0.9]), row("unpriced", "active", null)];
  assert.equal(widestGap(rows)?.name, "under");
  assert.equal(widestGap([rows[2]!, rows[3]!]), null);
});
