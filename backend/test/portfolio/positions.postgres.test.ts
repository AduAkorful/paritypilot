import { openDatabase } from "../../src/db.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { Keypair } from "@solana/web3.js";
import { createManualBasket } from "@paritypilot/domain";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "@paritypilot/protocol";
import type { ObservedGroup } from "@paritypilot/domain";
import { CatalogService } from "../../src/catalog/service.js";
import { MemoryCatalogStore } from "../../src/catalog/store.js";
import type { WalletMarketDirectory } from "../../src/portfolio/discovery.js";
import { WalletPositionOverview } from "../../src/portfolio/positions.js";

const url = process.env.PARITY_TEST_DATABASE_URL;
const address = () => Keypair.generate().publicKey.toBase58();

test("Positions adds bounded market name and creation date enrichment to basket rows", { skip: !url && "isolated migrated database required" }, async () => {
  const db = openDatabase(url!);
  const wallet = address(), groupAddress = address(), markets = [address(), address(), address()] as [string, string, string];
  const id = randomUUID(), scopedId = randomUUID(), scope = "a".repeat(64), createdAt = new Date("2026-12-01T10:20:30.000Z");
  const now = Math.floor(Date.now() / 1000);
  const group: ObservedGroup = {
    programId: PREDICT_PROGRAM_ID, groupAddress, authority: address(), groupId: "position-fixture", name: "Verified fixture market",
    startUnix: now - 60, endUnix: now + 3600, resolved: false, winningLeg: 255, slot: "100", observedAtUnix: now,
    legs: markets.map((market, index) => ({ address: market, groupAddress, collateralMint: DEVNET_MUSDC_MINT, endUnix: now + 3600, resolved: false, label: `Outcome ${index + 1}` })),
  };
  const catalog = new CatalogService(new MemoryCatalogStore(), { programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT }, "memory");
  await catalog.applyRead([group], now, false);
  const directory = { discover: async () => ({ wallet, markets: [], nextCursor: null, inventoryObservedSlot: null,
    inventoryUnavailable: true, truncated: false, unmatchedMintCount: null, coverage: "current_catalog_and_tracked_markets" as const,
    historyIncomplete: true as const, executionEnabled: false as const }) } as unknown as WalletMarketDirectory;
  try {
    const basket = createManualBasket(id, wallet, markets);
    await db.trackedBasketPlan.create({ data: { id, wallet, requestId: randomUUID(), groupAddress, fingerprint: "fixture", budgetMicro: "10000000",
      legs: JSON.stringify(markets.map(market => ({ market, mint: address() }))), createdAt } });
    await db.manualBasket.create({ data: { id, wallet, version: 0, state: JSON.stringify(basket) } });
    const result = await new WalletPositionOverview(db, directory, { cluster: "devnet", rpcUrl: "http://127.0.0.1:1", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT }, catalog).read(wallet);
    assert.equal(result.baskets.length, 1);
    assert.equal(result.baskets[0]?.groupName, group.name);
    assert.equal(result.baskets[0]?.createdAtUnix, Math.floor(createdAt.getTime() / 1000));
    assert.equal(result.baskets[0]?.status, "empty");
    assert.equal(result.baskets[0]?.basket?.legs.length, 3);
    assert.equal(result.walletTotals, null);

    await db.trackedBasketPlan.create({ data: { id: scopedId, wallet, browserScope: scope, requestId: randomUUID(),
      groupAddress, fingerprint: "fixture", budgetMicro: "10000000", legs: JSON.stringify(markets.map(market => ({ market, mint: address() }))), createdAt } });
    const overview = new WalletPositionOverview(db, directory, { cluster: "devnet", rpcUrl: "http://127.0.0.1:1", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT }, catalog);
    assert.deepEqual((await overview.read(wallet, undefined, undefined, scope)).baskets.map(basket => basket.id), [scopedId]);
    assert.deepEqual((await overview.read(wallet, undefined, undefined, "b".repeat(64))).baskets, []);
  } finally {
    await db.manualBasket.deleteMany({ where: { id } });
    await db.trackedBasketPlan.deleteMany({ where: { id: { in: [id, scopedId] } } });
    await db.$disconnect();
  }
});
