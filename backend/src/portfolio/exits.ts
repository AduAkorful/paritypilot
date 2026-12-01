import type { PrismaClient } from "@prisma/client";
import { PublicKey } from "@solana/web3.js";
import { valueSimulatedExit, type WalletExitEstimate } from "@paritypilot/domain";
import { openReadClient, readSimulatedExit, type NetworkConfig } from "@paritypilot/protocol";
import { PortfolioLedger } from "./service.js";
const chain = { open: openReadClient, quote: readSimulatedExit };
export class WalletExitEstimates {
  constructor(private readonly db: PrismaClient, private readonly network: NetworkConfig, private readonly reads = chain) {}
  async read(wallet: string, market: string, mint: string): Promise<WalletExitEstimate<bigint>> {
    try {
      if (await this.db.manualExecutionReservation.findUnique({ where: { wallet_market: { wallet, market } } })) throw new Error("An execution reservation requires reconciliation before exit estimates");
      const { client } = this.reads.open(this.network);
      const simulation = await this.reads.quote(client, this.network, new PublicKey(wallet), new PublicKey(market), new PublicKey(mint));
      if (simulation.mint !== mint) throw new Error("Exit observation mint mismatch");
      const ledger = await new PortfolioLedger(this.db, this.network.collateralMint).read(wallet, market);
      const values = valueSimulatedExit(simulation, ledger, ledger.throughSlot, Math.floor(Date.now() / 1000));
      return { wallet, market, mint, status: "simulated" as const, ...values, sourceSlot: simulation.sourceSlot, simulationSlot: simulation.simulationSlot, quotedAtUnix: simulation.quotedAtUnix, networkFeeLamports: simulation.networkFeeLamports, independentScenario: true, executionEnabled: false, historyIncomplete: true };
    } catch (error) {
      return { wallet, market, mint, status: "unavailable" as const, reason: error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, "[endpoint]").slice(0, 240) : "Exit estimate unavailable", executionEnabled: false, independentScenario: true };
    }
  }
}
