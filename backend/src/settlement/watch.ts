import { supportedOutcomeCount } from "@paritypilot/domain";
import type { PrismaClient } from "@prisma/client";
import type { CatalogService } from "../catalog/service.js";
import type { WalletSettlementService } from "./service.js";

/** Independently observe finalized legs in tracked baskets, with a bounded batch per tick. */
export class SettlementWatch {
  private cursor: string | undefined;

  constructor(
    private readonly db: PrismaClient,
    private readonly catalog: CatalogService,
    private readonly settlement: WalletSettlementService,
  ) {}

  async run() {
    const resolved = new Map((await this.catalog.list()).flatMap(record => {
      const observation = record.observation;
      return observation?.resolved && supportedOutcomeCount(observation.legs.length)
        ? [[record.groupAddress, observation] as const] : [];
    }));
    if (!resolved.size) return;
    const baskets = await this.db.trackedBasketPlan.findMany({
      where: {
        groupAddress: { in: [...resolved.keys()] },
        ...(this.cursor ? { id: { gt: this.cursor } } : {}),
      },
      orderBy: { id: "asc" },
      take: 12,
      select: { id: true, wallet: true, groupAddress: true },
    });
    for (const basket of baskets) {
      const legs = resolved.get(basket.groupAddress)?.legs;
      if (!legs) continue;
      for (const leg of legs.keys()) {
        const market = legs[leg];
        if (!market?.resolved) continue;
        await this.settlement.read(basket.wallet, basket.groupAddress, market.address, leg);
      }
      this.cursor = basket.id;
    }
    if (baskets.length < 12) this.cursor = undefined;
  }
}
