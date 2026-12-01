import { PublicKey } from "@solana/web3.js";
import { routeCatalog } from "../catalog/http.js";
import { CatalogRequestError, type CatalogService } from "../catalog/service.js";
import { historyWindow } from "../intelligence/history.js";

type PublicGroup = { groupAddress: string; [key: string]: unknown };
function projectMarket(row: PublicGroup, nowUnix: number) {
 const observed = typeof row.observedAtUnix === "number" ? row.observedAtUnix : 0;
 const age = nowUnix - observed;
 return { groupAddress:row.groupAddress,name:row.name,authority:row.authority,programId:row.programId,collateralMint:row.collateralMint,source:row.source,approvalStatus:row.approvalStatus,outcomeLabels:row.outcomeLabels,legAddresses:row.legAddresses,endUnix:row.endUnix,cutoffUnix:row.cutoffUnix,integrityOk:row.integrityOk,reasons:row.reasons,observedAtUnix:observed,slot:row.slot,snapshotFresh:observed>0 && age>=0 && age<=15,
   quote:row.budgetMicro===null ? null : {budgetMicro:row.budgetMicro,protectedSurplusMicro:row.protectedSurplusMicro,optimisticSurplusMicro:row.optimisticSurplusMicro,yesPrices:row.yesPrices,yesPriceSum:row.yesPriceSum,drift:row.drift,sizingCoverage:row.sizingCoverage??null,quotedAtUnix:row.quotedAtUnix,fresh:row.quoteFresh,eligible:row.quoteEligible,reason:row.quoteReason,simulated:false,solFeeNote:row.solFeeNote},executable:false };
}
export function partnerLoopback(address: string | undefined): boolean { return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1"; }
type HistoryRead = (group: string, window: "24h" | "7d" | "30d", maximum: number) => Promise<unknown>;
function canonical(value: string) { try { if (new PublicKey(value).toBase58() !== value) throw Error(); } catch { throw new CatalogRequestError("Canonical group address required.",400); } return value; }
function parameters(url: URL, allowed: string[]) {
  if ([...url.searchParams.keys()].some(k => !allowed.includes(k)) || allowed.some(k => url.searchParams.getAll(k).length > 1)) throw new CatalogRequestError("Unknown or duplicate parameter.",400);
}
function bounded(value: string | null, fallback: number, min: number, max: number) {
  if (value === null) return fallback;
  if (!/^[1-9]\d*$/.test(value)) throw new CatalogRequestError("Invalid numeric parameter.",400);
  const n = Number(value); if (!Number.isSafeInteger(n) || n < min || n > max) throw new CatalogRequestError(`Parameter must be ${min}–${max}.`,400); return n;
}
export async function partnerRead(input:{url:URL;service:CatalogService;history?:HistoryRead;nowUnix:number}) {
 const {url,service,nowUnix}=input;
 const base={apiVersion:"v1" as const,cluster:"devnet" as const,asOfUnix:nowUnix,executionEnabled:false as const};
 if(url.pathname==="/api/v1/markets") {
  parameters(url,["limit","cursor"]); const limit=bounded(url.searchParams.get("limit"),20,1,50), rawCursor=url.searchParams.get("cursor"), cursor=rawCursor===null?"":canonical(rawCursor);
  const result=await routeCatalog({method:"GET",path:"/catalog",body:{},operator:null,cluster:"devnet",service,isOperator:()=>false,nowUnix,refresh:async()=>{}});
  const records=(result.body as {groups:PublicGroup[]}).groups.filter(row=>row.groupAddress>cursor).sort((a,b)=>a.groupAddress<b.groupAddress?-1:a.groupAddress>b.groupAddress?1:0);
  const rows=records.slice(0,limit);
  return {status:200,body:{...base,coverage:"reviewed_catalog_only",catalogMayChangeBetweenPages:true,limit,nextCursor:records.length>limit?rows.at(-1)!.groupAddress:null,markets:rows.map(row=>projectMarket(row,nowUnix))}};
 }
 const match=url.pathname.match(/^\/api\/v1\/markets\/([^/]+)\/history$/);
 if(match) {
  parameters(url,["window","points"]);let decoded:string; try { decoded=decodeURIComponent(match[1]!); } catch { throw new CatalogRequestError("Canonical group address required.",400); }
  const group=canonical(decoded),window=historyWindow(url.searchParams.get("window")??undefined),points=bounded(url.searchParams.get("points"),100,2,100);
  const reviewed=await routeCatalog({method:"GET",path:`/catalog/${group}`,body:{},operator:null,cluster:"devnet",service,isOperator:()=>false,nowUnix,refresh:async()=>{}});
  if(reviewed.status!==200)return {status:404,body:{...base,error:"Market history is not in the reviewed catalog."}};
  if(!input.history)return {status:503,body:{...base,error:"Market history unavailable."}};
  const history=await input.history(group,window,points);
  return {status:200,body:{...base,history}};
 }
 return {status:404,body:{...base,error:"API route not found."}};
}
