import { supportedOutcomeCount } from "@paritypilot/domain";
import type { WalletLpDirectoryPage, WalletLpMarket } from "@paritypilot/domain";
import { PublicKey } from "@solana/web3.js";
import { openReadClient, readLpPositions, type NetworkConfig } from "@paritypilot/protocol";
import type { CatalogService } from "../catalog/service.js";
const chain = { open: openReadClient, read: readLpPositions };
/** Cursor advances over scanned markets, including absent and unavailable accounts. */
export class WalletLpDirectory {
  constructor(private readonly catalog: CatalogService, private readonly network: NetworkConfig, private readonly reads = chain) {}
  async discover(wallet: string, cursor = ""): Promise<WalletLpDirectoryPage> {
    const records = await this.catalog.list();
    const ordered = [...records].sort((a,b) => a.groupAddress < b.groupAddress ? -1 : a.groupAddress > b.groupAddress ? 1 : 0);
    const index = new Map<string, Omit<WalletLpMarket, "positionAddress">>();
    const ambiguous = new Set<string>(); let invalidCatalogEntries = 0;
    for (const record of ordered.slice(0,1000)) {
      const group = record.observation;
      if (!group || group.programId !== this.network.programId || group.groupAddress !== record.groupAddress || !supportedOutcomeCount(group.legs.length) || group.legs.some(l => l.collateralMint !== this.network.collateralMint || l.groupAddress !== record.groupAddress)) { invalidCatalogEntries++; continue; }
      for (const [legIndex, leg] of group.legs.entries()) {
        try { if (new PublicKey(leg.address).toBase58() !== leg.address) throw Error(); } catch { invalidCatalogEntries++; continue; }
        if (index.has(leg.address)) { index.delete(leg.address); ambiguous.add(leg.address); }
        else if (!ambiguous.has(leg.address)) index.set(leg.address,{market:leg.address,group:record.groupAddress,groupName:record.name,label:leg.label,legIndex});
      }
    }
    const markets = [...index.values()].sort((a,b)=>a.market < b.market ? -1 : a.market > b.market ? 1 : 0).filter(m => m.market > cursor);
    const page = markets.slice(0,40);
    const common = { wallet, scanned: page.length, nextCursor: markets.length > page.length ? page.at(-1)!.market : null, catalogGroupsTruncated: ordered.length > 1000, invalidCatalogEntries, ambiguousMarkets: ambiguous.size, coverage: "direct_lp_accounts_in_current_catalog" as const, catalogMayChangeBetweenPages: true as const, executionEnabled: false as const };
    if (!page.length) return { ...common, slot: null, observedAtUnix: null, absent: 0, positions: [], unavailableCount: 0 };
    const {client} = this.reads.open(this.network);
    const snapshot = await this.reads.read(client,this.network,new PublicKey(wallet),page.map(m=>new PublicKey(m.market)));
    if (snapshot.wallet !== wallet || snapshot.rows.length !== page.length || snapshot.rows.some((row,i)=>row.wallet!==wallet || row.market!==page[i]!.market || row.slot!==snapshot.slot)) throw new Error("LP discovery response identity mismatch");
    return { ...common, slot: snapshot.slot, observedAtUnix: snapshot.observedAtUnix, absent: snapshot.rows.filter(r=>r.status==="absent").length,
      positions: snapshot.rows.flatMap((r,i)=>r.status==="present" ? [{...page[i]!,positionAddress:r.positionAddress}] : []),
      unavailableCount: snapshot.rows.filter(r=>r.status==="unavailable").length };
  }
}
