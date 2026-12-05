import assert from "node:assert/strict";
import test from "node:test";
import { DEVNET_GENESIS_HASH, MAINNET_GENESIS_HASH, loadNetworkConfig } from "../src/network.js";
import { createFailoverFetch } from "../src/rpc-failover.js";

const PRIMARY = "https://primary.example";
const BACKUP = "https://backup.example";
const MAINNET = "https://mainnet.example";

function provider(behaviour: Record<string, (body: string) => Response>) {
  const calls: string[] = [];
  const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const handler = behaviour[url];
    if (!handler) throw new Error(`unreachable ${url}`);
    return handler(String(init?.body ?? ""));
  }) as typeof fetch;
  return { fake, calls };
}

const rpc = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
const genesisOr = (hash: string, result: unknown) => (body: string) => rpc(body.includes("getGenesisHash") ? hash : result);
const getSlot = { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }) };

test("uses the primary while it is healthy", async () => {
  const { fake, calls } = provider({ [PRIMARY]: () => rpc(7), [BACKUP]: genesisOr(DEVNET_GENESIS_HASH, 8) });
  const failover = createFailoverFetch(PRIMARY, [BACKUP], { fetch: fake });
  assert.equal((await (await failover(PRIMARY, getSlot)).json()).result, 7);
  assert.deepEqual(calls, [PRIMARY]);
});

test("moves to a verified devnet fallback on 429 and cools the primary", async () => {
  let clock = 1_000;
  const { fake, calls } = provider({ [PRIMARY]: () => new Response("max usage reached", { status: 429 }), [BACKUP]: genesisOr(DEVNET_GENESIS_HASH, 8) });
  const failover = createFailoverFetch(PRIMARY, [BACKUP], { fetch: fake, now: () => clock });
  assert.equal((await (await failover(PRIMARY, getSlot)).json()).result, 8);
  assert.deepEqual(calls, [PRIMARY, BACKUP, BACKUP], "primary, backup genesis check, backup request");
  calls.length = 0;
  await failover(PRIMARY, getSlot);
  assert.deepEqual(calls, [BACKUP], "primary is skipped while cooling");
  clock += 60_000;
  calls.length = 0;
  await failover(PRIMARY, getSlot);
  assert.equal(calls[0], PRIMARY, "primary is retried after its cooldown");
});

test("never routes through a fallback that is not devnet", async () => {
  const { fake, calls } = provider({ [PRIMARY]: () => new Response("down", { status: 503 }), [MAINNET]: genesisOr(MAINNET_GENESIS_HASH, 9) });
  const failover = createFailoverFetch(PRIMARY, [MAINNET], { fetch: fake });
  const response = await failover(PRIMARY, getSlot);
  assert.equal(response.status, 503, "the primary's own error surfaces");
  assert.deepEqual(calls, [PRIMARY, MAINNET], "only the genesis probe reached the mainnet URL");
  assert.equal(failover.endpoints().find(endpoint => endpoint.url === MAINNET)?.healthy, false);
});

test("passes unrelated URLs straight through", async () => {
  const { fake, calls } = provider({ "https://other.example": () => rpc(1) });
  const failover = createFailoverFetch(PRIMARY, [BACKUP], { fetch: fake });
  await failover("https://other.example", getSlot);
  assert.deepEqual(calls, ["https://other.example"]);
});

test("reads a deduplicated fallback list from the environment", () => {
  const config = loadNetworkConfig({ SOLANA_RPC_URL: PRIMARY, SOLANA_RPC_FALLBACK_URLS: ` ${BACKUP}, ,${PRIMARY},${BACKUP}` });
  assert.deepEqual(config.rpcFallbackUrls, [BACKUP]);
});
