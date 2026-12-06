import test from "node:test";
import assert from "node:assert/strict";
import { EMPTY_MARKET_FILTERS, filterMarkets, parseCollateralFilter, priceDirection, sampleHistory as sampleRecorded, summarizeMarketHistory as summarizeRecorded, type MarketHistoryPoint } from "../src/market-intelligence.js";
// These cases use readings 15 seconds apart, the spacing of rows recorded before the move to one a minute.
const summarizeMarketHistory=(points:readonly MarketHistoryPoint[])=>summarizeRecorded(points,15);
const sampleHistory=(points:readonly MarketHistoryPoint[],maximum:number)=>sampleRecorded(points,maximum,15);
const point=(observedAtUnix:number,patch:Partial<MarketHistoryPoint>={}):MarketHistoryPoint=>({groupAddress:"g",outcomeLabels:["A","B","C"],legAddresses:["a","b","c"],observedAtUnix,slot:String(observedAtUnix),fingerprint:"f",source:"controlled_demo",approvalStatus:"approved",reviewed:true,reasons:[],yesPrices:[0.4,0.3,0.4],quote:{budgetMicro:"10000000",protectedSurplusMicro:"1",optimisticSurplusMicro:"5",eligible:false,reason:"unvalidated"},...patch});
test("history summarizes exact protected amounts by budget and separates price direction from execution",()=>{
 const a=point(100),b=point(115,{yesPrices:[0.2,0.2,0.2],quote:{...a.quote!,protectedSurplusMicro:"-900719925474099300"}}),c=point(130,{quote:{...a.quote!,budgetMicro:"5000000",protectedSurplusMicro:"900719925474099301"}});
 const s=summarizeMarketHistory([a,b,c]);assert.equal(s.directions.overround,2);assert.equal(s.directions.underround,1);assert.equal(s.budgets[0]?.positiveProtectedSamples,1);assert.equal(s.budgets[0]?.quoteEligibleSamples,0);assert.equal(s.budgets[0]?.worstProtectedMicro,"-900719925474099300");assert.equal(s.budgets[1]?.bestProtectedMicro,"900719925474099301");assert.equal(s.executionEnabled,false);
 assert.equal(priceDirection([0.5,0.25,0.25]),"balanced");assert.equal(priceDirection([NaN,0,0]),"unavailable");
});
test("history detects collection gaps, policy/identity changes, bad amounts and ordering",()=>{
 const s=summarizeMarketHistory([point(100),point(200,{fingerprint:"changed",approvalStatus:"suspended",reasons:["suspended"]})]);assert.equal(s.gapCount,1);assert.equal(s.changeCount,1);assert.equal(s.changes[0]?.before.approvalStatus,"approved");assert.equal(s.changes[0]?.after.approvalStatus,"suspended");
 for(const points of [[point(100),point(100)],[point(100),point(99)],[point(100),point(115,{groupAddress:"other"})],[point(100,{yesPrices:[1.1,0,0]})],[point(100,{quote:{...point(100).quote!,protectedSurplusMicro:"1.5"}})]])assert.throws(()=>summarizeMarketHistory(points));
});
test("decimated chart samples preserve first/last and mark hidden identity, unavailable-price and collection gaps",()=>{
 const points=Array.from({length:20},(_,i)=>point(i*15));points[5]=point(75,{yesPrices:null});points[11]=point(165,{fingerprint:"other"});
 const s=sampleHistory(points,3);assert.equal(s.length,3);assert.equal(s[0]?.observedAtUnix,0);assert.equal(s.at(-1)?.observedAtUnix,285);assert.equal(s[1]?.breakBefore,true);assert.equal(s[2]?.breakBefore,true);
 assert.throws(()=>sampleHistory(points,721));assert.deepEqual(sampleHistory([],2),[]);
});
test("advanced filters use exact micro units, combine predicates and preserve input ranking",()=>{
 const base={groupAddress:"g",name:"BTC vs ETH",authority:"resolver",outcomeLabels:["BTC","ETH","SOL"],source:"reviewed_external",approvalStatus:"approved",endUnix:200,yesPrices:[0.4,0.4,0.4],protectedSurplusMicro:"1000001",reasons:[]};
 const rows=[{...base,groupAddress:"a"},{...base,groupAddress:"b",protectedSurplusMicro:"1000000"},{...base,groupAddress:"c",source:"controlled_demo",endUnix:90}];
 assert.deepEqual(filterMarkets(rows,{...EMPTY_MARKET_FILTERS,minimumProtected:"1.000001",search:"eTh",source:"reviewed_external",direction:"overround",expiresWithinSeconds:101},100).map(r=>r.groupAddress),["a"]);
 assert.deepEqual(filterMarkets(rows,EMPTY_MARKET_FILTERS,100).map(r=>r.groupAddress),["a","b","c"]);
 assert.equal(filterMarkets(rows,{...EMPTY_MARKET_FILTERS,minimumProtected:"0.0000001"},100).length,0);
 assert.equal(filterMarkets(rows,{...EMPTY_MARKET_FILTERS,lifecycle:"ended"},100)[0]?.groupAddress,"c");
 assert.equal(parseCollateralFilter("1.000001"),1000001n);assert.equal(parseCollateralFilter("1e6"),null);assert.equal(parseCollateralFilter("-1"),null);
});
test("creator quality counts priced samples and only compares consecutive consistent observations",()=>{
 const points=[point(100,{yesPrices:[0.34,0.33,0.33]}),point(115,{yesPrices:[0.35,0.33,0.33]}),point(130,{yesPrices:[0.36,0.33,0.33]}),point(145,{yesPrices:[0.36,0.33,0.33]}),point(160,{yesPrices:[0.34,0.33,0.33]}),point(175,{yesPrices:null}),point(190,{yesPrices:[0.34,0.33,0.33]}),point(250,{yesPrices:[0.34,0.33,0.33]}),point(265,{yesPrices:[0.34,0.33,0.33],fingerprint:"changed"}),point(280,{yesPrices:[0.34,0.33,0.33],fingerprint:"changed",outcomeLabels:["X","B","C"]})];
 const q=summarizeMarketHistory(points).quality;
 assert.equal(q.pricedSamples,9);assert.equal(q.withinOnePercent,7);assert.equal(q.withinFivePercent,9);assert.equal(q.meanAbsoluteDriftPpm,5556);assert.equal(q.maxAbsoluteDriftPpm,20000);
 assert.equal(q.comparablePairs,4);assert.equal(q.tightened,1);assert.equal(q.widened,2);assert.equal(q.unchanged,1);assert.equal(q.excludedPairs,5);
});
test("quality reports unknown averages and no inferred movements for empty or unpriced history",()=>{
 for(const points of [[],[point(100,{yesPrices:null}),point(115,{yesPrices:null})]]){
  const q=summarizeMarketHistory(points).quality;assert.equal(q.pricedSamples,0);assert.equal(q.meanAbsoluteDriftPpm,null);assert.equal(q.maxAbsoluteDriftPpm,null);assert.equal(q.comparablePairs,0);assert.equal(q.excludedPairs,Math.max(points.length-1,0));
 }
});

test("YES evidence starts independently and positive windows break at gaps and rule changes", () => {
  const positive = { ...point(90).quote!, protectedSurplusMicro: "12", eligible: true };
  const history = summarizeMarketHistory([
    point(90, { quote: positive }), // legacy observation with NO evidence only
    point(105, { quote: positive, yesQuotes: [positive] }),
    point(121, { quote: positive, yesQuotes: [positive] }),
    point(150, { quote: positive, yesQuotes: [positive] }),
    point(165, { fingerprint: "changed", quote: positive, yesQuotes: [positive] }),
  ]);
  const [no, yes] = history.strategyBudgets;
  assert.deepEqual([no?.quotedSamples, no?.positiveWindows, no?.sampledPositiveSeconds], [5, 3, 31]);
  assert.deepEqual([yes?.quotedSamples, yes?.positiveWindows, yes?.sampledPositiveSeconds], [4, 3, 16]);
  assert.equal(history.budgets.length, 1);
});
