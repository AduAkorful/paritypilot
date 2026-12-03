import type { ObservedGroup, ObservedLeg } from "@paritypilot/domain";

/** The account fields the catalog mapper reads. Kept free of the SDK so tests do not load it. */
export type GroupAccountView = {
  authority: { toBase58(): string };
  groupId: { toString(): string };
  startTs: { toNumber(): number };
  endTs: { toNumber(): number };
  legCount: number;
  legs: { toBase58(): string }[];
  resolved: boolean;
  winningLeg: number;
  name: number[];
};

export type MarketAccountView = {
  group: { toBase58(): string };
  collateralMint: { toBase58(): string };
  endTs: { toNumber(): number };
  resolved: boolean;
  winningSide?: number;
  name: number[];
};

export function decodeAccountName(bytes: number[]): string {
  const end = bytes.indexOf(0);
  const slice = end === -1 ? bytes : bytes.slice(0, end);
  return new TextDecoder().decode(Uint8Array.from(slice)).trim();
}

export function mapGroupAccount(args: {
  programId: string;
  groupAddress: string;
  group: GroupAccountView;
  markets: (MarketAccountView | null)[];
  slot: string;
  observedAtUnix: number;
}): ObservedGroup {
  const count = args.group.legCount;
  const legKeys = args.group.legs.slice(0, count);
  const legs: ObservedLeg[] = legKeys.map((leg, index) => {
    const market = args.markets[index] ?? null;
    return {
      address: leg.toBase58(),
      groupAddress: market?.group.toBase58() ?? "",
      collateralMint: market?.collateralMint.toBase58() ?? "",
      endUnix: market ? market.endTs.toNumber() : 0,
      resolved: market?.resolved ?? false,
      ...(market?.winningSide === undefined ? {} : { winningSide: market.winningSide === 1 ? "yes" : market.winningSide === 2 ? "no" : null }),
      label: market ? decodeAccountName(market.name) : "",
    };
  });
  return {
    programId: args.programId,
    groupAddress: args.groupAddress,
    authority: args.group.authority.toBase58(),
    groupId: args.group.groupId.toString(),
    name: decodeAccountName(args.group.name),
    startUnix: args.group.startTs.toNumber(),
    endUnix: args.group.endTs.toNumber(),
    resolved: args.group.resolved,
    winningLeg: args.group.winningLeg,
    legs,
    slot: args.slot,
    observedAtUnix: args.observedAtUnix,
  };
}
