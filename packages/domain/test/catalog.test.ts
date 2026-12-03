import assert from "node:assert/strict";
import test from "node:test";
import {
  REGULAR_CUTOFF_SECONDS,
  classifyGroup,
  type CatalogPolicy,
  type ObservedGroup,
} from "../src/catalog.js";

const now = 1_700_000_000;
const end = now + 3600;

function group(overrides: Partial<ObservedGroup> = {}): ObservedGroup {
  const groupAddress = "Group111111111111111111111111111111111111";
  const legs = [0, 1, 2].map((index) => ({
    address: `Leg${index}11111111111111111111111111111111111111`,
    groupAddress,
    collateralMint: "mint",
    endUnix: end,
    resolved: false,
    label: `Outcome ${index}`,
  }));
  return {
    programId: "program",
    groupAddress,
    authority: "authority",
    groupId: "1",
    name: "Sample",
    startUnix: now - 60,
    endUnix: end,
    resolved: false,
    winningLeg: 255,
    legs,
    slot: "10",
    observedAtUnix: now,
    ...overrides,
  };
}

function policy(overrides: Partial<CatalogPolicy> = {}): CatalogPolicy {
  return {
    programId: "program",
    collateralMint: "mint",
    nowUnix: now,
    source: "reviewed_external",
    approval: "candidate",
    approvedFingerprint: null,
    quoteValidated: false,
    chainHalted: false,
    ...overrides,
  };
}

test("a sound chain snapshot is not executable before quote evidence and approval", () => {
  const decision = classifyGroup(group(), policy());
  assert.equal(decision.integrityOk, true);
  assert.equal(decision.executable, false);
  assert.deepEqual(decision.reasons, ["unapproved", "quote_unvalidated"]);
  assert.equal(decision.lane, "regular");
});

test("approval cannot make a structurally invalid group executable", () => {
  const broken = group();
  broken.legs[0] = { ...broken.legs[0]!, collateralMint: "other" };
  const decision = classifyGroup(
    broken,
    policy({ approval: "approved", quoteValidated: true, approvedFingerprint: null }),
  );
  assert.equal(decision.integrityOk, false);
  assert.equal(decision.executable, false);
  assert.ok(decision.reasons.includes("wrong_collateral"));
});

test("suspension blocks a group that would otherwise pass", () => {
  const decision = classifyGroup(group(), policy({ approval: "suspended", quoteValidated: true }));
  assert.equal(decision.integrityOk, true);
  assert.equal(decision.executable, false);
  assert.ok(decision.reasons.includes("suspended"));
});

test("quote evidence and approval make a fresh regular group executable", () => {
  const sample = group();
  const fingerprint = classifyGroup(sample, policy()).fingerprint;
  const decision = classifyGroup(
    sample,
    policy({ approval: "approved", quoteValidated: true, approvedFingerprint: fingerprint }),
  );
  assert.equal(decision.executable, true);
  assert.deepEqual(decision.reasons, []);
});

test("the regular cutoff blocks trading inside fifteen minutes of expiry", () => {
  const decision = classifyGroup(
    group(),
    policy({ nowUnix: end - REGULAR_CUTOFF_SECONDS }),
  );
  assert.ok(decision.reasons.includes("regular_cutoff"));
  assert.equal(decision.executable, false);
});

test("a labelled short-expiry demo is segregated and still not executable", () => {
  const demo = group({ startUnix: now - 30, endUnix: now + 120 });
  demo.legs = demo.legs.map((leg) => ({ ...leg, endUnix: demo.endUnix }));
  const decision = classifyGroup(demo, policy({ source: "controlled_demo", nowUnix: now }));
  assert.equal(decision.lane, "short_expiry_demo");
  assert.equal(decision.reasons.includes("regular_cutoff"), false);
  assert.equal(decision.executable, false);
});

test("stale, halted, missing, and changed groups stay out of the executable ranking", () => {
  const sample = group();
  const fingerprint = classifyGroup(sample, policy()).fingerprint;
  const stale = classifyGroup(sample, policy({ nowUnix: now + 16, approval: "approved", quoteValidated: true }));
  assert.ok(stale.reasons.includes("stale_snapshot"));
  assert.equal(stale.executable, false);

  const halted = classifyGroup(sample, policy({ chainHalted: true, approval: "approved", quoteValidated: true }));
  assert.equal(halted.executable, false);

  const missing = classifyGroup(sample, policy({ accountMissing: true, approval: "approved", quoteValidated: true }));
  assert.ok(missing.reasons.includes("account_missing"));
  assert.equal(missing.executable, false);

  const changed = classifyGroup(
    sample,
    policy({ approval: "approved", quoteValidated: true, approvedFingerprint: `${fingerprint}|nope` }),
  );
  assert.ok(changed.reasons.includes("structure_changed"));
  assert.equal(changed.executable, false);
});

test("duplicate legs, mismatched parents, and a closed lifecycle are integrity failures", () => {
  const duplicate = group();
  duplicate.legs[1] = { ...duplicate.legs[0]! };
  const duplicateDecision = classifyGroup(duplicate, policy());
  assert.ok(duplicateDecision.reasons.includes("duplicate_leg"));

  const orphan = group();
  orphan.legs[2] = { ...orphan.legs[2]!, groupAddress: "elsewhere" };
  assert.ok(classifyGroup(orphan, policy()).reasons.includes("leg_group_mismatch"));

  const closed = group({ resolved: true, winningLeg: 0 });
  assert.ok(classifyGroup(closed, policy()).reasons.includes("lifecycle_closed"));

  const inconsistent = group({ resolved: true, winningLeg: 9 });
  assert.ok(classifyGroup(inconsistent, policy()).reasons.includes("resolution_inconsistent"));
});


test("cancellation is a closed lifecycle and an unopened group cannot become executable", () => {
  const cancelled = classifyGroup(group({ resolved: true, winningLeg: 255 }), policy());
  assert.ok(cancelled.reasons.includes("lifecycle_closed"));
  assert.ok(!cancelled.reasons.includes("resolution_inconsistent"));
  const pending = classifyGroup(group({ startUnix: now + 10 }), policy({ approval: "approved", quoteValidated: true }));
  assert.ok(pending.reasons.includes("pending_start"));
  assert.equal(pending.executable, false);
});
