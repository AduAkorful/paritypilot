import { supportedOutcomeCount } from "@paritypilot/domain";
import { PublicKey } from "@solana/web3.js";
import { AUTOMATIC_BASKET_LIMIT_MICRO, MAX_BUDGET_MICRO, outcomeRouteView, type OutcomeQuoteView, bestTestedScenario, classifyGroup, QUOTE_MAX_AGE_SECONDS, REGULAR_CUTOFF_SECONDS, SCANNER_MAX_AGE_SECONDS, type ObservedGroup, type ScannerSizing, type Strategy } from "@paritypilot/domain";
import { analyzeMarketSizes, compareOutcomeMarkets, assertDevnetSendAllowed, openReadClient, readQuoteGroup, type NetworkConfig } from "@paritypilot/protocol";
import { reviewedBy } from "./auto-approval.js";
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
  private readonly sizings = new Map<string, ReturnType<typeof analyzeMarketSizes>>();
  private readonly outcomeViews = new Map<string, OutcomeQuoteView>();

  /**
   * The two ways to back each outcome of a listed market, sized to the same amount at risk, from the last
   * price snapshot. Display only: a buy is always priced again from fresh chain state.
   */
  async outcomes(address: string, amountMicro: bigint, snapshot: SizeSnapshot | null): Promise<OutcomeQuoteView> {
    const approved = await this.catalog.get(address), audit = approved ? await this.catalog.approvals(address) : [];
    const approval = approved?.approvalStatus === "approved" && approved.approvedFingerprint
      ? [...audit].reverse().find(event => event.newStatus === "approved" && event.fingerprint === approved.approvedFingerprint && event.reviewEvidence) : undefined;
    if (!approved || !approval) throw new CatalogRequestError("A listed market is required.", 404);
    const row = snapshot, now = this.now();
    if (!row || row.group.groupAddress !== address || !supportedOutcomeCount(row.markets.length) || row.markets.some(market => !market)) throw new CatalogRequestError("This market has no current prices.", 409);
    if (row.group.resolved || row.group.endUnix <= now || row.group.startUnix > now || now < row.group.observedAtUnix) throw new CatalogRequestError("This market is not trading.", 409);
    const ceiling = reviewedBy(approval) === "automatic" ? AUTOMATIC_BASKET_LIMIT_MICRO : MAX_BUDGET_MICRO;
    if (amountMicro > ceiling) throw new CatalogRequestError("The amount is above this market's limit.", 400);
    const key = [address, row.group.slot, row.group.observedAtUnix, amountMicro, ceiling].join(":");
    const cached = this.outcomeViews.get(key);
    if (cached) return cached;
    const view: OutcomeQuoteView = {
      groupAddress: address, amountMicro: amountMicro.toString(), capitalCeilingMicro: ceiling.toString(),
      observedAtUnix: row.group.observedAtUnix, validUntilUnix: Math.min(row.group.observedAtUnix + SCANNER_MAX_AGE_SECONDS, row.group.endUnix - 1), slot: row.group.slot,
      outcomes: row.group.legs.map((leg, index) => {
        const result = compareOutcomeMarkets(row.markets, index, amountMicro, ceiling, row.group.observedAtUnix);
        return { leg: index, label: leg.label, comparedAtRiskMicro: result.comparedAtRiskMicro.toString(), direct: outcomeRouteView(result.direct), indirect: outcomeRouteView(result.indirect), cheaper: result.cheaper, advantageMicro: result.advantageMicro?.toString() ?? null };
      }),
    };
    if (this.outcomeViews.size >= 128) this.outcomeViews.delete(this.outcomeViews.keys().next().value!);
    this.outcomeViews.set(key, view);
    return view;
  }
  async analyze(address:string, budgets:bigint[], slippageBps:number, strategy:Strategy, compare = false, snapshot?: SizeSnapshot): Promise<ScannerSizing> {
    try { if(new PublicKey(address).toBase58()!==address)throw Error(); } catch { throw new CatalogRequestError("Canonical group address required.",400); }
    const approved=await this.catalog.get(address), audit=approved?await this.catalog.approvals(address):[];
    if(!approved || approved.approvalStatus!=="approved" || !approved.approvedFingerprint || !audit.some(a=>a.newStatus==="approved"&&a.fingerprint===approved.approvedFingerprint&&a.reviewEvidence))throw new CatalogRequestError("Reviewed approved market required.",404);
    const row=snapshot ?? await this.read(address), now=this.now();
    if(row.group.groupAddress!==address)throw new CatalogRequestError("Market identity mismatch.",503);
    const decision=classifyGroup(row.group,{programId:this.network.programId,collateralMint:this.network.collateralMint,nowUnix:now,source:approved.source,approval:approved.approvalStatus,approvedFingerprint:approved.approvedFingerprint,quoteValidated:false,chainHalted:this.catalog.health.tradingSuspended});
    const age = now - row.group.observedAtUnix;
    const displayOnlyStale = age > QUOTE_MAX_AGE_SECONDS &&
      decision.reasons.every(reason => reason === "stale_snapshot" || reason === "quote_unvalidated");
    if(!decision.integrityOk && !displayOnlyStale)throw new CatalogRequestError("Market integrity or freshness unavailable.",409);
    // The last snapshot stays readable for display; its deadline below is never extended.
    if(age<0)throw new CatalogRequestError("Market observation expired.",409);
    const benchmarkBudgets = [...new Set([...budgets, 5_000_000n, 10_000_000n, 25_000_000n].map(String))].map(BigInt);
    // A stale-but-bounded snapshot may support a clearly expired display estimate.
    // Never extend its actionable quote deadline; the wallet preparation reads fresh chain state.
    const analysisNow=Math.min(now,row.group.observedAtUnix+QUOTE_MAX_AGE_SECONDS);
    // Sizing is pure maths over one snapshot, so every page polling the same snapshot shares one result.
    const sized=(side:Strategy,amounts:readonly bigint[])=>{
      const key=[address,row.group.slot,row.group.observedAtUnix,slippageBps,side,amounts.join(",")].join(":");
      const cached=this.sizings.get(key);
      if(cached)return cached;
      const result=analyzeMarketSizes(row.markets,[...amounts],slippageBps,side,row.group.observedAtUnix,analysisNow);
      if(this.sizings.size>=256)this.sizings.delete(this.sizings.keys().next().value!);
      this.sizings.set(key,result);
      return result;
    };
    const scenarios=sized(strategy,benchmarkBudgets);
    const other: Strategy = strategy === "no" ? "yes" : "no";
    const comparison = compare ? { strategy: other, scenarios: sized(other, budgets) } : undefined;
    const current=await this.catalog.get(address), after=this.now();
    const cutoffUnix = row.group.endUnix - (decision.lane === "regular" ? REGULAR_CUTOFF_SECONDS : 0);
    const validUntilUnix = Math.min(row.group.observedAtUnix + SCANNER_MAX_AGE_SECONDS, cutoffUnix - 1);
    if(after<row.group.observedAtUnix || !current || current.approvalStatus!=="approved" || current.decisionVersion!==approved.decisionVersion || current.approvedFingerprint!==approved.approvedFingerprint || current.source!==approved.source || this.catalog.health.tradingSuspended)throw new CatalogRequestError("Market observation or approval changed; retry.",409);
    const positive = scenarios.filter(s => s.status === "estimate" && BigInt(s.protectedSurplusMicro ?? "0") > 0n);
    return {groupAddress:address,strategy,slippageBps,observedAtUnix:row.group.observedAtUnix,validUntilUnix,slot:row.group.slot,scenarios,comparison,bestTestedBudgetMicro:bestTestedScenario(scenarios)?.budgetMicro??null,largestPositiveTestedBudgetMicro:positive.map(s => BigInt(s.budgetMicro)).reduce<bigint|null>((a,b)=>a===null||b>a?b:a,null)?.toString()??null,executionEnabled:false,simulated:false,solFee:"unmeasured",independentScenarios:true};
  }
}
