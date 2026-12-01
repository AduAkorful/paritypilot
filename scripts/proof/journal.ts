import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import type { ProofEffects, ProofReceipt } from "@paritypilot/domain";
import type { ProofObservation, ProofWatch } from "@paritypilot/protocol";
export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function atomicJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`, fd = openSync(temp, "w", 0o600);
  try { writeFileSync(fd, JSON.stringify(value, null, 2) + "\n"); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, path);
  const directory = openSync(dirname(path), "r"); try { fsyncSync(directory); } finally { closeSync(directory); }
}
export type Operation = {
  id: string; signature: string; messageHash: string; rawTransaction: string; lastValidBlockHeight: number;
  watch: ProofWatch; effects: ProofEffects; before: ProofObservation; quotedAtUnix: number | null;
  packetBytes: number; accountCount: number; expectedNetworkFeeLamports: string | null; state: "prepared" | "broadcast_intent" | "submitted" | "unknown" | "reconciled" | "failed" | "mismatch" | "preflight_failed" | "expired_absent";
  simulation: { err: unknown; units: number | null; slot: number; logs: string[] } | null;
  result?: { after: ProofObservation; receipt: ProofReceipt; measurements: ReturnType<typeof import("@paritypilot/domain").verifyProofEffects> };
  absenceEvidence?: { previousSeal: string; anchorSlot: number; anchorHash: string; anchorHeight: number; endSlot: number; endHeight: number; blockCount: number; lastValidBlockHeight: number; blockDigest: string; observedSlot: string };
  issue?: string; recovery?: { kind: "self_creator_fee"; previousSeal: string; previousIssue: string; recoveredAt: string }; seal?: string;
};
export type ProofRun = { schema: 2; runner: "checkpointed-proof-v2"; id: string; identity: Record<string, unknown>; identitySeal: string; context: Record<string, unknown>; operations: Record<string, Operation>; notes: Record<string, unknown>; complete: boolean; seal?: string };
export class ProofJournal {
  readonly run: ProofRun;
  constructor(readonly path: string, initial?: ProofRun) {
    if (initial && existsSync(path)) throw new Error("Proof run already exists; resume it instead");
    try { this.run = initial ?? JSON.parse(readFileSync(path, "utf8")) as ProofRun; }
    catch { throw new Error("Private proof journal is unreadable; no checkpoint contents were logged"); }
    if (this.run.schema !== 2 || this.run.runner !== "checkpointed-proof-v2" || digest(this.run.identity) !== this.run.identitySeal) throw new Error("Invalid proof run identity/version");
    const { seal, ...body } = this.run;
    if (!initial && (!seal || digest(body) !== seal)) throw new Error("Proof journal checksum mismatch");
    for (const op of Object.values(this.run.operations)) this.verify(op);
    if (initial) this.save();
  }
  verify(op: Operation) { const { seal, ...body } = op; if (!seal || digest(body) !== seal) throw new Error("Proof operation checkpoint checksum mismatch"); }
  save() { const { seal: _old, ...body } = this.run; this.run.seal = digest(body); atomicJson(this.path, this.run); }
  put(op: Operation) { const { seal: _seal, ...body } = op; op.seal = digest(body); this.run.operations[op.id] = op; this.save(); }
  context<T>(key: string, create: () => T): T {
    if (!(key in this.run.context)) { this.run.context[key] = create(); this.save(); }
    return this.run.context[key] as T;
  }
  note(key: string, value: unknown) { this.run.notes[key] = value; this.save(); }
  publicReport() {
    const { seal: _localSeal, ...body } = this.run;
    const report = { ...body, operations: Object.fromEntries(Object.entries(this.run.operations).map(([id, op]) => { const { rawTransaction: _private, seal: _privateSeal, ...publicOp } = op; return [id, publicOp]; })) };
    return { ...report, reportSeal: digest(report) };
  }
}
