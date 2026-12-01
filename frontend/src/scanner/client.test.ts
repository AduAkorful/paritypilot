import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { Keypair } from "@solana/web3.js";
import { readBasketSizing, readScannerCatalog, ScannerRequestError } from "./client";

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
