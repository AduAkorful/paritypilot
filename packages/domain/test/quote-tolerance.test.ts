import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";
import { reconcileProofReceipt, type ProofEffects, type ProofBalances, type ProofReceipt } from "../src/proof-accounting.js";

const evidencePath = path.resolve(import.meta.dirname, "../../../evidence/protocol-proof.json");

type SwapRecord = {
  quotedOutput?: number;
  settledOutput?: number | null;
  signature?: string | null;
};

type ProofEvidence = {
  schema?: number; complete?: boolean; reportSeal?: string; quoteAcceptanceThreshold?: unknown;
  identity?: { groups?: { normal?: { id: number }; cancellation?: { id: number } } };
  operations?: Record<string, { id: string; signature: string; state: string; expectedNetworkFeeLamports: string | null; effects: ProofEffects; before: ProofBalances; result?: { after: ProofBalances; receipt: ProofReceipt; measurements: unknown[] } }>;
  notes?: Record<string, { walletKind?: string; verdict?: string; operation?: string; enabledInApp?: boolean }>;

  atomicExecutionEnabledInApp?: boolean;
  fundingBlocked?: { reason?: string };
  quoteTolerance?: { maxRelative?: number | null; samples?: number[] };
  creatorSwap?: SwapRecord;
  externalSwap?: SwapRecord;
  shortResolvePosition?: SwapRecord;
  atomic?: { verdict?: string; enabledInApp?: boolean; signature?: string | null };
  settlement?: {
    resolveSignature?: string;
    claim?: { signature?: string };
    cancel?: { signature?: string };
  };
};

function loadEvidence(): ProofEvidence | null {
  if (!existsSync(evidencePath)) return null;
  return JSON.parse(readFileSync(evidencePath, "utf8")) as ProofEvidence;
}

function relativeGap(quoted: number, settled: number): number {
  return Math.abs(settled - quoted) / quoted;
}

const evidence = loadEvidence();
const maxRelative = evidence?.quoteTolerance?.maxRelative;
const completedV2 = evidence?.schema === 2 && evidence.complete === true;
const bound = typeof maxRelative === "number" && Number.isFinite(maxRelative);

test("atomic execution stays disabled in the app when local proof evidence is present", { skip: evidence ? false : "local Devnet proof reports are not included in the repository" }, () => {
  assert.ok(evidence);
  assert.equal(evidence.atomicExecutionEnabledInApp, false);
  if (evidence.atomic) assert.equal(evidence.atomic.enabledInApp, false);
});

test("measured quote gap is the recorded tolerance", { skip: bound || completedV2 ? false : "waiting for devnet quote signatures" }, () => {
  assert.ok(evidence);
  if (completedV2) {
    const { reportSeal, ...body } = evidence;
    assert.equal(reportSeal, createHash("sha256").update(JSON.stringify(body)).digest("hex"));
    assert.equal(evidence.quoteAcceptanceThreshold, null, "observed gaps must not become an unapproved application tolerance");
    const operations = Object.values(evidence.operations ?? {});
    const swaps = operations.filter(o => o.effects.kind === "swaps" && o.state === "reconciled");
    assert.ok(swaps.length >= 8, "creator, three external NO legs and short settlement positions need reconciled samples");
    for (const op of operations.filter(o => o.state === "reconciled")) {
      assert.ok(op.result); assert.equal(op.result.receipt.signature, op.signature);
      assert.equal(op.expectedNetworkFeeLamports, op.result.receipt.feeLamports);
      assert.deepEqual(reconcileProofReceipt(op.before, op.result.after, op.result.receipt, op.effects), op.result.measurements);
    }
    const groups = evidence.identity?.groups;
    assert.ok(groups?.normal && groups.cancellation);
    for (const [groupId, expectedLegs] of [[groups.normal.id, [1]], [groups.cancellation.id, [0, 1, 2]]] as const) {
      for (const leg of expectedLegs) {
        const operation: NonNullable<ProofEvidence["operations"]>[string] | undefined = evidence.operations?.[`${groupId}:claim:${leg}`];
        assert.equal(operation?.state, "reconciled", "The required lifecycle claim must reconcile.");
        assert.equal(operation?.effects.kind, "claim");
      }
    }
    const cells = Object.values(evidence.notes ?? {}).filter(n => n.walletKind);
    assert.ok(cells.filter(n => n.walletKind === "local_keypair").length >= 3);
    for (const cell of cells) {
      assert.equal(cell.enabledInApp, false);
      assert.ok(["validated", "not_validated"].includes(cell.verdict ?? ""));
      if (cell.walletKind === "guest" || cell.walletKind === "phantom") assert.equal(cell.verdict, "not_validated");
      if (cell.verdict === "validated") assert.equal(evidence.operations?.[cell.operation ?? ""]?.state, "reconciled");
    }
    return;
  }
  assert.equal(evidence.fundingBlocked, undefined);
  assert.ok(bound);
  const swaps = [evidence.creatorSwap, evidence.externalSwap, evidence.shortResolvePosition];
  for (const swap of swaps) {
    assert.equal(typeof swap?.signature, "string");
    assert.ok(swap?.signature);
    assert.equal(typeof swap?.quotedOutput, "number");
    assert.equal(typeof swap?.settledOutput, "number");
    const gap = relativeGap(swap!.quotedOutput!, swap!.settledOutput!);
    assert.ok(gap <= maxRelative! + 1e-12);
  }
  assert.ok(evidence.atomic?.verdict === "validated" || evidence.atomic?.verdict === "not_validated");
  assert.equal(typeof evidence.settlement?.resolveSignature, "string");
  assert.equal(typeof evidence.settlement?.claim?.signature, "string");
  assert.equal(typeof evidence.settlement?.cancel?.signature, "string");
  const samples = evidence.quoteTolerance?.samples ?? [];
  assert.equal(Math.max(...samples), maxRelative);
});
