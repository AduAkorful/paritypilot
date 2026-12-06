import { openDatabase } from "../../src/db.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { PrismaManualBasketStore } from "../../src/execution/prisma-store.js";
import { ManualBasketService } from "../../src/execution/store.js";

const url = process.env.PARITY_TEST_DATABASE_URL;
test("the database persists ambiguous attempts and serializes cross-basket reservations", { skip: !url && "set PARITY_TEST_DATABASE_URL to an isolated migrated test database" }, async () => {
  const prefix = randomUUID();
  const wallet = `wallet-${prefix}`;
  const market = `market-${prefix}`;
  const ids = [`${prefix}-a`, `${prefix}-b`];
  const db1 = openDatabase(url!);
  const db2 = openDatabase(url!);
  const a = new ManualBasketService(new PrismaManualBasketStore(db1));
  const b = new ManualBasketService(new PrismaManualBasketStore(db2));
  try {
    await a.create(ids[0]!, wallet, [market, `${prefix}-a2`, `${prefix}-a3`]);
    await b.create(ids[1]!, wallet, [market, `${prefix}-b2`, `${prefix}-b3`]);
    const first = await a.apply(ids[0]!, 0, { type: "acknowledge" });
    const second = await b.apply(ids[1]!, 0, { type: "acknowledge" });
    const attempts = await Promise.allSettled([
      a.apply(ids[0]!, first.version, { type: "prepare", leg: 0, wallet, attemptId: `${prefix}-attempt-a`, quoteId: "q1" }),
      b.apply(ids[1]!, second.version, { type: "prepare", leg: 0, wallet, attemptId: `${prefix}-attempt-b`, quoteId: "q2" }),
    ]);
    assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1);
    const winnerIndex = attempts.findIndex((r) => r.status === "fulfilled");
    const winner = winnerIndex === 0 ? a : b;
    const loser = winnerIndex === 0 ? b : a;
    const winningId = ids[winnerIndex]!;
    const losingId = ids[1 - winnerIndex]!;
    const winningAttempt = `${prefix}-attempt-${winnerIndex === 0 ? "a" : "b"}`;
    let state = (attempts[winnerIndex] as PromiseFulfilledResult<Awaited<ReturnType<typeof a.get>>>).value!;
    state = await winner.apply(winningId, state.version, { type: "submitted", leg: 0, attemptId: winningAttempt, signature: "sig" });
    state = await winner.apply(winningId, state.version, { type: "unknown", leg: 0, attemptId: winningAttempt });
    const child = `import {createClient} from '@libsql/client'; const c=createClient({url:process.env.PARITY_TEST_DATABASE_URL,authToken:process.env.PARITY_TEST_DATABASE_AUTH_TOKEN}); const r=await c.execute({sql:'SELECT state FROM ManualBasket WHERE id = ?',args:[process.env.TEST_BASKET_ID]}); console.log(r.rows[0].state); c.close();`;
    const restored = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", child], { cwd: process.cwd(), env: { ...process.env, TEST_BASKET_ID: winningId }, encoding: "utf8" }));
    assert.equal(restored.legs[0].status, "unknown");
    assert.equal(restored.legs[0].signature, "sig");
    await assert.rejects(loser.apply(losingId, 1, { type: "prepare", leg: 0, wallet, attemptId: `${prefix}-retry`, quoteId: "q3" }));
    state = await winner.apply(winningId, state.version, { type: "confirmed", leg: 0, attemptId: winningAttempt, signature: "sig" });
    state = await winner.apply(winningId, state.version, { type: "reconciled", leg: 0, attemptId: winningAttempt, signature: "sig", acquiredMicro: "1" });
    assert.equal((await loser.apply(losingId, 1, { type: "prepare", leg: 0, wallet, attemptId: `${prefix}-retry`, quoteId: "q3" })).basket.legs[0].status, "awaiting_signature");
    const race = await Promise.allSettled([
      winner.apply(winningId, state.version, { type: "wallet_changed" }),
      winner.apply(winningId, state.version, { type: "acknowledge" }),
    ]);
    assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  } finally {
    await db1.manualExecutionReservation.deleteMany({ where: { wallet } });
    await db1.manualBasket.deleteMany({ where: { id: { in: ids } } });
    await Promise.all([db1.$disconnect(), db2.$disconnect()]);
  }
});
