export const marketIds = ["harbour", "inland", "kiln", "marsh"] as const;
export type MarketId = (typeof marketIds)[number];

export function isMarketId(id: string): id is MarketId {
  return (marketIds as readonly string[]).includes(id);
}

export function safeFrom(value: string | undefined) {
  if (value === "/size/harbour" || value === "/size/inland" || value === "/review") return value;
  return "/size/harbour";
}
