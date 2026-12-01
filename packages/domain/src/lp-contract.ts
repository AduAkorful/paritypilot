import type { lpSharePercentage } from "./lp-share.js";

type LpAccountSnapshot = {
  wallet: string;
  market: string;
  positionAddress: string;
  slot: string;
  observedAtUnix: number;
  executionEnabled: false;
};

export type WalletLpPosition = LpAccountSnapshot & { totalShares: string } & (
  | { status: "absent"; position: null }
  | { status: "present"; position: {
      shares: string;
      sharePercentage: ReturnType<typeof lpSharePercentage>;
      collateralDepositedMicro: string;
      excessYesMicro: string;
      excessNoMicro: string;
    } }
);

export type WalletLpMarket = {
  market: string;
  group: string;
  groupName: string;
  label: string;
  legIndex: number;
  positionAddress: string;
};

export type WalletLpDirectoryPage = {
  wallet: string;
  positions: WalletLpMarket[];
  scanned: number;
  absent: number;
  unavailableCount: number;
  invalidCatalogEntries: number;
  ambiguousMarkets: number;
  nextCursor: string | null;
  slot: string | null;
  observedAtUnix: number | null;
  coverage: "direct_lp_accounts_in_current_catalog";
  catalogGroupsTruncated: boolean;
  catalogMayChangeBetweenPages: true;
  executionEnabled: false;
};
