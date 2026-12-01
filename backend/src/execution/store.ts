import { createManualBasket, transitionManualBasket, type ManualBasket, type ManualEvent } from "@paritypilot/domain";

export type VersionedBasket = { version: number; basket: ManualBasket };
export interface ManualBasketStore {
  create(basket: ManualBasket): Promise<boolean>;
  get(id: string): Promise<VersionedBasket | null>;
  compareAndSet(expectedVersion: number, basket: ManualBasket): Promise<boolean>;
}

/** Internal service only: authentication and chain verification are not provided here. */
export class ManualBasketService {
  constructor(private readonly store: ManualBasketStore) {}
  async create(id: string, wallet: string, addresses: [string, string, string]): Promise<VersionedBasket> {
    const basket = createManualBasket(id, wallet, addresses);
    if (!await this.store.create(basket)) throw new Error("Basket already exists");
    return { basket, version: 0 };
  }
  async get(id: string): Promise<VersionedBasket | null> { return this.store.get(id); }
  async apply(id: string, version: number, event: ManualEvent): Promise<VersionedBasket> {
    const current = await this.store.get(id);
    if (!current || current.version !== version) throw new Error("Basket missing or changed; reload before proceeding");
    const basket = transitionManualBasket(current.basket, event);
    if (!await this.store.compareAndSet(version, basket)) throw new Error("Basket changed; reload before proceeding");
    return { basket, version: version + 1 };
  }
}

export class MemoryManualBasketStore implements ManualBasketStore {
  private readonly rows = new Map<string, VersionedBasket>();
  private readonly reservations = new Map<string, { basketId: string; attemptId: string; market: string }>();
  async create(basket: ManualBasket): Promise<boolean> {
    if (this.rows.has(basket.id)) return false;
    this.rows.set(basket.id, structuredClone({ basket, version: 0 }));
    return true;
  }
  async get(id: string): Promise<VersionedBasket | null> { return structuredClone(this.rows.get(id) ?? null); }
  async compareAndSet(expectedVersion: number, basket: ManualBasket): Promise<boolean> {
    const current = this.rows.get(basket.id);
    if (!current || current.version !== expectedVersion || current.basket.wallet !== basket.wallet) return false;
    const waiting = basket.legs.find((leg) => leg.status === "awaiting_signature");
    if (waiting) {
      const key = JSON.stringify([basket.wallet, waiting.address]);
      const existing = this.reservations.get(key);
      if (existing && (existing.basketId !== basket.id || existing.attemptId !== waiting.attemptId)) return false;
      if (!existing && [...this.reservations.values()].some((r) => r.basketId === basket.id || r.attemptId === waiting.attemptId)) return false;
      this.reservations.set(key, { basketId: basket.id, attemptId: waiting.attemptId!, market: waiting.address });
    }
    for (const leg of basket.legs) {
      if (leg.status !== "reconciled") continue;
      const key = JSON.stringify([basket.wallet, leg.address]);
      const reservation = this.reservations.get(key);
      if (reservation?.basketId === basket.id && reservation.attemptId === leg.attemptId) this.reservations.delete(key);
    }
    this.rows.set(basket.id, structuredClone({ basket, version: expectedVersion + 1 }));
    return true;
  }
}
