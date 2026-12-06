import type { Prisma, PrismaClient } from "@prisma/client";
import type { ManualBasket } from "@paritypilot/domain";
import type { ManualBasketStore, VersionedBasket } from "./store.js";
import { createSkippingDuplicates } from "../db.js";

const staleWrite = new Error("stale execution basket write");
export class PrismaManualBasketStore implements ManualBasketStore {
  constructor(private readonly db: PrismaClient) {}
  async create(basket: ManualBasket): Promise<boolean> {
    const result = await createSkippingDuplicates(row => this.db.manualBasket.create(row), [{ id: basket.id, wallet: basket.wallet, version: 0, state: JSON.stringify(basket) }]);
    return result.count === 1;
  }
  async get(id: string): Promise<VersionedBasket | null> {
    const row = await this.db.manualBasket.findUnique({ where: { id } });
    if (!row) return null;
    const basket = JSON.parse(row.state) as ManualBasket;
    if (basket.id !== row.id || basket.wallet !== row.wallet) throw new Error("Stored basket identity mismatch");
    return { basket, version: row.version };
  }
  async compareAndSet(expectedVersion: number, basket: ManualBasket): Promise<boolean> {
    try {
      return await this.db.$transaction(async (tx) => {
        return compareAndSetBasket(tx, expectedVersion, basket);
      });
    } catch (error) {
      if (error === staleWrite) return false;
      throw error;
    }
  }
}

/** Transaction-scoped reservation and CAS used by the receipt journal as well. */
export async function compareAndSetBasket(tx: Prisma.TransactionClient, expectedVersion: number, basket: ManualBasket): Promise<boolean> {
  const waiting = basket.legs.find((leg) => leg.status === "awaiting_signature");
  if (waiting) {
    if (!waiting.attemptId) throw new Error("Missing attempt identity");
    const reservation = await createSkippingDuplicates(row => tx.manualExecutionReservation.create(row), [{ wallet: basket.wallet, market: waiting.address, basketId: basket.id, attemptId: waiting.attemptId }]);
    if (reservation.count !== 1) {
      const existing = await tx.manualExecutionReservation.findUnique({ where: { wallet_market: { wallet: basket.wallet, market: waiting.address } } });
      if (!existing || existing.basketId !== basket.id || existing.attemptId !== waiting.attemptId) return false;
    }
  }
  const result = await tx.manualBasket.updateMany({
    where: { id: basket.id, wallet: basket.wallet, version: expectedVersion },
    data: { state: JSON.stringify(basket), version: { increment: 1 } },
  });
  if (result.count !== 1) throw staleWrite;
  for (const leg of basket.legs) {
    if (leg.status === "reconciled" && leg.attemptId) {
      await tx.manualExecutionReservation.deleteMany({ where: { wallet: basket.wallet, market: leg.address, basketId: basket.id, attemptId: leg.attemptId } });
    }
  }
  return true;
}
