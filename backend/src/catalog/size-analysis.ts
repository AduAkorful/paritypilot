import { PublicKey } from "@solana/web3.js";
import { bestTestedScenario, classifyGroup, QUOTE_MAX_AGE_SECONDS, REGULAR_CUTOFF_SECONDS, SCANNER_MAX_AGE_SECONDS, type ObservedGroup, type ScannerSizing, type Strategy } from "@paritypilot/domain";
import { analyzeMarketSizes, assertDevnetSendAllowed, openReadClient, readQuoteGroup, type NetworkConfig } from "@paritypilot/protocol";
import { CatalogRequestError, type CatalogService } from "./service.js";
export type SizeSnapshot = { group: ObservedGroup; markets: (object | null)[] };
type ChainReader = (address: string) => Promise<SizeSnapshot>;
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
  async analyze(address:string, budgets:bigint[], slippageBps:number, strategy:Strategy, compare = false, snapshot?: SizeSnapshot): Promise<ScannerSizing> {
    try { if(new PublicKey(address).toBase58()!==address)throw Error(); } catch { throw new CatalogRequestError("Canonical group address required.",400); }
    const approved=await this.catalog.get(address), audit=approved?await this.catalog.approvals(address):[];
    if(!approved || approved.approvalStatus!=="approved" || !approved.approvedFingerprint || !audit.some(a=>a.newStatus==="approved"&&a.fingerprint===approved.approvedFingerprint&&a.reviewEvidence))throw new CatalogRequestError("Reviewed approved market required.",404);
    const row=snapshot ?? await this.read(address), now=this.now();
    if(row.group.groupAddress!==address)throw new CatalogRequestError("Market identity mismatch.",503);
    const decision=classifyGroup(row.group,{programId:this.network.programId,collateralMint:this.network.collateralMint,nowUnix:now,source:approved.source,approval:approved.approvalStatus,approvedFingerprint:approved.approvedFingerprint,quoteValidated:false,chainHalted:this.catalog.health.tradingSuspended});
    const age = now - row.group.observedAtUnix;
    const displayOnlyStale = age > QUOTE_MAX_AGE_SECONDS && age <= SCANNER_MAX_AGE_SECONDS &&
      decision.reasons.every(reason => reason === "stale_snapshot" || reason === "quote_unvalidated");
    if(!decision.integrityOk && !displayOnlyStale)throw new CatalogRequestError("Market integrity or freshness unavailable.",409);
    if(age<0 || age>SCANNER_MAX_AGE_SECONDS)throw new CatalogRequestError("Market observation expired.",409);
    const benchmarkBudgets = [...new Set([...budgets, 5_000_000n, 10_000_000n, 25_000_000n].map(String))].map(BigInt);
    // A stale-but-bounded snapshot may support a clearly expired display estimate.
    // Never extend its actionable quote deadline; the wallet preparation reads fresh chain state.
    const analysisNow=Math.min(now,row.group.observedAtUnix+QUOTE_MAX_AGE_SECONDS);
    const scenarios=analyzeMarketSizes(row.markets,benchmarkBudgets,slippageBps,strategy,row.group.observedAtUnix,analysisNow);
    const other: Strategy = strategy === "no" ? "yes" : "no";
    const comparison = compare ? { strategy: other, scenarios: analyzeMarketSizes(row.markets, budgets, slippageBps, other, row.group.observedAtUnix, analysisNow) } : undefined;
    const current=await this.catalog.get(address), after=this.now();
    const cutoffUnix = row.group.endUnix - (decision.lane === "regular" ? REGULAR_CUTOFF_SECONDS : 0);
    const validUntilUnix = Math.min(row.group.observedAtUnix + QUOTE_MAX_AGE_SECONDS, cutoffUnix - 1);
    if(after<row.group.observedAtUnix || !current || current.approvalStatus!=="approved" || current.decisionVersion!==approved.decisionVersion || current.approvedFingerprint!==approved.approvedFingerprint || current.source!==approved.source || this.catalog.health.tradingSuspended)throw new CatalogRequestError("Market observation or approval changed; retry.",409);
    const positive = scenarios.filter(s => s.status === "estimate" && BigInt(s.protectedSurplusMicro ?? "0") > 0n);
    return {groupAddress:address,strategy,slippageBps,observedAtUnix:row.group.observedAtUnix,validUntilUnix,slot:row.group.slot,scenarios,comparison,bestTestedBudgetMicro:bestTestedScenario(scenarios)?.budgetMicro??null,largestPositiveTestedBudgetMicro:positive.map(s => BigInt(s.budgetMicro)).reduce<bigint|null>((a,b)=>a===null||b>a?b:a,null)?.toString()??null,executionEnabled:false,simulated:false,solFee:"unmeasured",independentScenarios:true};
  }
}
