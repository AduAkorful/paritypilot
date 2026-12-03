import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { Keypair } from "@solana/web3.js";
import { readBasketSizing, readBasketSizingView, readLastRecordedPricesBatch, readScannerCatalog, ScannerRequestError } from "../../src/scanner/client";

test("scanner validates quote inputs before making a request", async () => {
  const backend = "http://127.0.0.1";
  await assert.rejects(readScannerCatalog({ backend, budgetMicro: 0n }), /range/);
  await assert.rejects(readBasketSizing({
    backend, group: Keypair.generate().publicKey.toBase58(), budgetsMicro: [4n, 4n], slippageBps: 100, strategy: "no",
  }), /distinct/);
});

test("an unavailable live catalog stays an error without a fallback dataset", async () => {
  const server = createServer((_request, response) => response.writeHead(503).end());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  try {
    await assert.rejects(readScannerCatalog({ backend: `http://127.0.0.1:${address.port}` }), error =>
      error instanceof ScannerRequestError && error.status === 503);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("sizing accepts additive benchmark scenarios and legacy requested-only responses", async () => {
  const group = Keypair.generate().publicKey.toBase58();
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const requested = url.searchParams.getAll("budget");
    const budgets = requested[0] === "5000000" ? ["5000000", "10000000", "25000000"] : requested;
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      groupAddress: group,
      strategy: "no",
      slippageBps: 100,
      observedAtUnix: 1_800_000_000,
      validUntilUnix: 1_800_000_005,
      slot: "1",
      scenarios: budgets.map(budgetMicro => ({ budgetMicro, strategy: "no", status: "unavailable", reason: "fixture" })),
      bestTestedBudgetMicro: null,
      largestPositiveTestedBudgetMicro: null,
      executionEnabled: false,
      simulated: false,
      solFee: "unmeasured",
      independentScenarios: true,
    }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  try {
    const backend = `http://127.0.0.1:${address.port}`;
    const benchmarked = await readBasketSizing({ backend, group, budgetsMicro: [5_000_000n], slippageBps: 100, strategy: "no" });
    assert.deepEqual(benchmarked.scenarios.map(scenario => scenario.budgetMicro), ["5000000", "10000000", "25000000"]);
    const legacy = await readBasketSizing({ backend, group, budgetsMicro: [7_000_000n], slippageBps: 100, strategy: "no" });
    assert.deepEqual(legacy.scenarios.map(scenario => scenario.budgetMicro), ["7000000"]);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("combined sizing accepts matching observations and rejects a changed slot", async () => {
  const group = Keypair.generate().publicKey.toBase58();
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const strategy = url.searchParams.get("strategy") ?? "no";
    const stale = url.searchParams.get("budget") === "7000000";
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      market: { groupAddress: group, authority: "authority", review: { authority: "authority" }, strategy, slot: "42", observedAtUnix: 1, quoteValidUntilUnix: 6 },
      sizing: { groupAddress: group, strategy, slippageBps: 100, slot: stale ? "43" : "42", observedAtUnix: 1, validUntilUnix: 6, scenarios: [] },
    }));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert(address && typeof address !== "string");
  try {
    const backend = `http://127.0.0.1:${address.port}`;
    const view = await readBasketSizingView({ backend, group, budgetMicro: 5_000_000n, slippageBps: 100, strategy: "yes" });
    assert.equal(view.market.strategy, "yes");
    assert.equal(view.market.slot, view.sizing?.slot);
    await assert.rejects(readBasketSizingView({ backend, group, budgetMicro: 7_000_000n, slippageBps: 100, strategy: "yes" }), error =>
      error instanceof ScannerRequestError && /requested observation/.test(error.message));
  } finally { server.close(); await once(server, "close"); }
});

test("historical price batches preserve canonical group order", async () => {
  const groups = [Keypair.generate().publicKey.toBase58(), Keypair.generate().publicKey.toBase58()];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      prices: url.searchParams.getAll("group").map(groupAddress => ({ groupAddress, cutoffUnix: 100, price: null })),
    }));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); assert(address && typeof address !== "string");
  try {
    const prices = await readLastRecordedPricesBatch({ backend: `http://127.0.0.1:${address.port}`, groups });
    assert.deepEqual(prices.map(item => item.groupAddress), groups);
  } finally { server.close(); await once(server, "close"); }
});
