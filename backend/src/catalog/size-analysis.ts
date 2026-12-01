import { PublicKey } from "@solana/web3.js";
import { bestTestedScenario, classifyGroup, QUOTE_MAX_AGE_SECONDS, REGULAR_CUTOFF_SECONDS, type ObservedGroup, type ScannerSizing, type Strategy } from "@paritypilot/domain";
import { analyzeMarketSizes, assertDevnetSendAllowed, openReadClient, readQuoteGroup, type NetworkConfig } from "@paritypilot/protocol";
import { CatalogRequestError, type CatalogService } from "./service.js";
type ChainReader = (address: string) => Promise<{ group: ObservedGroup; markets: (object | null)[] }>;
export class SizeAnalysisService {
  private readonly read: ChainReader;
  constructor(private readonly catalog: CatalogService, private readonly network: NetworkConfig, reader?: ChainReader, private readonly now=()=>Math.floor(Date.now()/1000)) {
    this.read=reader ?? (async address => {
      const { client, connection }=openReadClient(network, 5_000);
      assertDevnetSendAllowed({...network,genesisHash:await connection.getGenesisHash()});
      const row=await readQuoteGroup(client,new PublicKey(address),this.now);
      if(!row)throw new CatalogRequestError("Market observation unavailable.",503);
      return row;
    });
  }
  async analyze(address:string, budgets:bigint[], slippageBps:number, strategy:Strategy, compare = false): Promise<ScannerSizing> {
    try { if(new PublicKey(address).toBase58()!==address)throw Error(); } catch { throw new CatalogRequestError("Canonical group address required.",400); }
    const approved=await this.catalog.get(address), audit=approved?await this.catalog.approvals(address):[];
    if(!approved || approved.approvalStatus!=="approved" || !approved.approvedFingerprint || !audit.some(a=>a.newStatus==="approved"&&a.fingerprint===approved.approvedFingerprint&&a.reviewEvidence))throw new CatalogRequestError("Reviewed approved market required.",404);
    const row=await this.read(address), now=this.now();
    if(row.group.groupAddress!==address)throw new CatalogRequestError("Market identity mismatch.",503);
    const decision=classifyGroup(row.group,{programId:this.network.programId,collateralMint:this.network.collateralMint,nowUnix:now,source:approved.source,approval:approved.approvalStatus,approvedFingerprint:approved.approvedFingerprint,quoteValidated:false,chainHalted:this.catalog.health.tradingSuspended});
    if(!decision.integrityOk)throw new CatalogRequestError("Market integrity or freshness unavailable.",409);
    if(now-row.group.observedAtUnix>QUOTE_MAX_AGE_SECONDS)throw new CatalogRequestError("Market observation expired.",409);
    const scenarios=analyzeMarketSizes(row.markets,budgets,slippageBps,strategy,row.group.observedAtUnix,now);
    const other: Strategy = strategy === "no" ? "yes" : "no";
    const comparison = compare ? { strategy: other, scenarios: analyzeMarketSizes(row.markets, budgets, slippageBps, other, row.group.observedAtUnix, now) } : undefined;
    const current=await this.catalog.get(address), after=this.now();
    const cutoffUnix = row.group.endUnix - (decision.lane === "regular" ? REGULAR_CUTOFF_SECONDS : 0);
    const validUntilUnix = Math.min(row.group.observedAtUnix + QUOTE_MAX_AGE_SECONDS, cutoffUnix - 1);
    if(after>validUntilUnix || after<row.group.observedAtUnix || !current || current.approvalStatus!=="approved" || current.decisionVersion!==approved.decisionVersion || current.approvedFingerprint!==approved.approvedFingerprint || current.source!==approved.source || this.catalog.health.tradingSuspended)throw new CatalogRequestError("Market observation or approval changed; retry.",409);
    return {groupAddress:address,strategy,slippageBps,observedAtUnix:row.group.observedAtUnix,validUntilUnix,slot:row.group.slot,scenarios,comparison,bestTestedBudgetMicro:bestTestedScenario(scenarios)?.budgetMicro??null,executionEnabled:false,simulated:false,solFee:"unmeasured",independentScenarios:true};
  }
}
