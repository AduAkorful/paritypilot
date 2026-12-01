import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
test("OS proof lock excludes a concurrent runner and releases after a crash", async () => {
 const dir = mkdtempSync(join(tmpdir(), "parity-proof-lock-")), lock = join(dir, "runner.lock");
 const child = spawn("flock", ["--no-fork", "-n", lock, process.execPath, "-e", "process.stdout.write('locked');setInterval(()=>{},1000)"], { stdio: ["ignore", "pipe", "pipe"] });
 try {
  await once(child.stdout, "data");
  assert.equal(spawnSync("flock", ["-n", lock, process.execPath, "-e", "process.exit(0)"]).status, 1);
  const closed = once(child, "exit"); child.kill("SIGKILL"); await closed;
  assert.equal(spawnSync("flock", ["-n", lock, process.execPath, "-e", "process.exit(0)"]).status, 0);
 } finally { child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); }
});
