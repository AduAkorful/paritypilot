import assert from "node:assert/strict";
import test from "node:test";
import { decodeAccountName, mapGroupAccount, type MarketAccountView } from "../src/group-map.js";

function key(text: string) {
  return { toBase58: () => text };
}

function bn(value: number) {
  return { toNumber: () => value, toString: () => String(value) };
}

test("account names stop at the first zero byte", () => {
  assert.equal(decodeAccountName([65, 108, 112, 104, 97, 0, 66]), "Alpha");
});

test("a group read keeps the three leg addresses and market labels", () => {
  const market = (label: number): MarketAccountView => ({
    group: key("group"),
    collateralMint: key("mint"),
    endTs: bn(500),
    resolved: false,
    name: [label, 0],
  });
  const observed = mapGroupAccount({
    programId: "program",
    groupAddress: "group",
    group: {
      authority: key("authority"),
      groupId: bn(7),
      startTs: bn(100),
      endTs: bn(500),
      legCount: 3,
      legs: [key("leg-a"), key("leg-b"), key("leg-c"), key("padding")],
      resolved: false,
      winningLeg: 255,
      name: [79, 110, 101, 0],
    },
    markets: [market(65), market(66), null],
    slot: "9",
    observedAtUnix: 120,
  });
  assert.equal(observed.name, "One");
  assert.deepEqual(
    observed.legs.map((leg) => leg.address),
    ["leg-a", "leg-b", "leg-c"],
  );
  assert.equal(observed.legs[0]?.label, "A");
  assert.equal(observed.legs[2]?.collateralMint, "");
  assert.equal(observed.groupId, "7");
});
