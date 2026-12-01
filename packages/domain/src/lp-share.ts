/** Display-only pool-share percentage in ten-thousandths of one percent, rounded down. */
export function lpSharePercentage(shares: bigint, totalShares: bigint): { units: number; decimals: 4; roundedDown: boolean } | null {
  const limit = 1n << 128n;
  if (shares < 0n || totalShares < 0n || shares >= limit || totalShares >= limit || shares > totalShares) throw new Error("Invalid LP share fraction");
  if (totalShares === 0n) return null;
  const scaled = shares * 1_000_000n;
  return { units: Number(scaled / totalShares), decimals: 4, roundedDown: scaled % totalShares !== 0n };
}
