import assert from "node:assert/strict";
import test from "node:test";
import { createManualBasket } from "@paritypilot/domain";
import { ManualBasketService, MemoryManualBasketStore } from "../../src/execution/store.js";
import { PrismaManualBasketStore } from "../../src/execution/prisma-store.js";
import type { PrismaClient } from "@prisma/client";

test("a restarted service restores an unknown attempt without allowing another leg", async () => {
  const store = new MemoryManualBasketStore();
  const service = new ManualBasketService(store);
  let current = await service.create("basket", "wallet", ["a", "b", "c"]);
  current = await service.apply("basket", current.version, { type: "acknowledge" });
  current = await service.apply("basket", current.version, { type: "prepare", leg: 0, wallet: "wallet", attemptId: "attempt", quoteId: "quote" });
  current = await service.apply("basket", current.version, { type: "submitted", leg: 0, attemptId: "attempt", signature: "signature" });
  await service.apply("basket", current.version, { type: "unknown", leg: 0, attemptId: "attempt" });
  const restarted = new ManualBasketService(store);
  const restored = await restarted.get("basket");
  assert.equal(restored?.basket.legs[0].status, "unknown");
  assert.equal(restored?.basket.legs[0].signature, "signature");
  await assert.rejects(restarted.apply("basket", restored!.version, { type: "prepare", leg: 1, wallet: "wallet", attemptId: "second", quoteId: "fresh" }));
});

test("concurrent updates and duplicate identities cannot overwrite an attempt", async () => {
  const service = new ManualBasketService(new MemoryManualBasketStore());
  const initial = await service.create("basket", "wallet", ["a", "b", "c"]);
  await assert.rejects(service.create("basket", "other", ["a", "b", "c"]));
  const results = await Promise.allSettled([
    service.apply("basket", initial.version, { type: "acknowledge" }),
    service.apply("basket", initial.version, { type: "wallet_changed" }),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  assert.equal((await service.get("basket"))?.version, 1);
});

test("Prisma adapter scopes version updates by basket and wallet", async () => {
  const basket = createManualBasket("basket", "wallet", ["a", "b", "c"]);
  let query: unknown;
  const db = { manualBasket: {
    createMany: async () => ({ count: 1 }),
    findUnique: async () => ({ id: basket.id, wallet: basket.wallet, version: 2, state: JSON.stringify(basket) }),
    updateMany: async (args: unknown) => { query = args; return { count: 1 }; },
  } } as unknown as PrismaClient;
  (db as unknown as { $transaction: unknown }).$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(db);
  const store = new PrismaManualBasketStore(db);
  assert.equal(await store.create(basket), true);
  assert.equal((await store.get("basket"))?.version, 2);
  assert.equal(await store.compareAndSet(2, basket), true);
  assert.deepEqual((query as { where: unknown }).where, { id: "basket", wallet: "wallet", version: 2 });
  assert.deepEqual((query as { data: { version: unknown } }).data.version, { increment: 1 });
});
