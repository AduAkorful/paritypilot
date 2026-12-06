import type { PortfolioBasket, PortfolioPosition } from "@paritypilot/domain";

export type BasketSection = "needs_recovery" | "ready_to_claim" | "open" | "complete";

function positive(value: { amount: string } | null | undefined): boolean {
  return Boolean(value && /^\d+$/.test(value.amount) && BigInt(value.amount) > 0n);
}

function zero(value: { amount: string } | null | undefined): boolean {
  return Boolean(value && /^\d+$/.test(value.amount) && BigInt(value.amount) === 0n);
}

function attributedTo(position: PortfolioPosition, basketId: string): boolean {
  return position.holdings.some(holding => holding.attribution?.some(lot =>
    lot.basketId === basketId && positive(lot.quantity)));
}

export function basketSection(basket: PortfolioBasket, positions: readonly PortfolioPosition[]): BasketSection {
  if (basket.status === "unavailable" || basket.status === "partial" || basket.status === "pending" || basket.status === "stopped") return "needs_recovery";
  if (!basket.basket) return "needs_recovery";
  const markets = new Set(basket.basket.legs.map(leg => leg.address));
  const related = positions.filter(position => markets.has(position.market));
  const readyToClaim = related.some(position => position.claimable && positive(position.claimable) &&
    position.claimBlockers.length === 0 && attributedTo(position, basket.id));
  if (readyToClaim) return "ready_to_claim";

  const resolved = related.length === markets.size && related.every(position => position.lifecycle === "resolved" || position.lifecycle === "cancelled");
  const fullyReconciled = related.length === markets.size && related.every(position => position.holdings.length === 2 &&
    position.holdings.every(holding => holding.status === "matched" && zero(holding.quantity)));
  if (resolved && fullyReconciled) return "complete";
  return "open";
}

export function basketClaimMarkets(basket: PortfolioBasket, positions: readonly PortfolioPosition[]): PortfolioPosition[] {
  if (!basket.basket) return [];
  const markets = new Set(basket.basket.legs.map(leg => leg.address));
  return positions.filter(position => markets.has(position.market) && position.claimBlockers.length === 0 &&
    positive(position.claimable) && attributedTo(position, basket.id));
}
