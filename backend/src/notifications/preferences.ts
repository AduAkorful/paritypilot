import { browserWallet } from "../wallet-auth/browser.js";
import { isWalletSessionRead } from "@paritypilot/domain/wallet-read";
import { validOpportunityBudget, type WalletAlerts } from "@paritypilot/domain";
import type { PrismaClient } from "@prisma/client";
import { PublicKey } from "@solana/web3.js";
import type { WalletReadAuth } from "../wallet-auth/auth.js";
import { randomUUID } from "node:crypto";
export class AlertPreferences {
  constructor(private readonly db: PrismaClient) {}
  async read(wallet: string): Promise<WalletAlerts> {
    const row=await this.db.walletAlertPreference.findUnique({where:{wallet}});
    const browserPushEnabled=await this.db.walletPushSubscription.count({where:{wallet}})>0;
    return {wallet,cutoffAlerts:row?.cutoffAlerts??true,qualityAlerts:row?.qualityAlerts??true,opportunityBudgetMicro:row?.opportunityBudgetMicro??null,minimumSurplusMicro:row?.minimumSurplusMicro??null,browserPushEnabled, ...(row?.opportunityStrategy === "yes" || row?.opportunityStrategy === "both" ? { opportunityStrategy: row.opportunityStrategy } : {})};
  }
  async subscribe(wallet:string,endpoint:string,p256dh:string,auth:string) {
    const host=process.env.PUSH_ALLOWED_HOSTS?.split(",").map(value=>value.trim().toLowerCase()).filter(Boolean)??[];
    let url:URL;try{url=new URL(endpoint);}catch{throw new Error("Invalid push endpoint.");}
    if(url.protocol!=="https:"||url.username||url.password||!host.includes(url.hostname.toLowerCase())||!/^[-_A-Za-z0-9]{80,200}$/.test(p256dh)||!/^[-_A-Za-z0-9]{16,64}$/.test(auth))throw new Error("Push provider or subscription keys are not allowed.");
    await this.db.walletPushSubscription.upsert({where:{endpoint},create:{id:randomUUID(),wallet,endpoint,p256dh,auth},update:{wallet,p256dh,auth}});
    return this.read(wallet);
  }
  async unsubscribe(wallet:string,endpoint:string) { await this.db.walletPushSubscription.deleteMany({where:{wallet,endpoint}});return this.read(wallet); }
  async write(wallet:string, cutoffAlerts:boolean, qualityAlerts:boolean, opportunityBudgetMicro:string|null=null, minimumSurplusMicro:string|null=null, opportunityStrategy: "yes" | "no" | "both" = "no"): Promise<WalletAlerts> {
    await this.db.walletAlertPreference.upsert({where:{wallet},create:{wallet,cutoffAlerts,qualityAlerts,opportunityBudgetMicro,minimumSurplusMicro,opportunityStrategy},update:{cutoffAlerts,qualityAlerts,opportunityBudgetMicro,minimumSurplusMicro,opportunityStrategy}});
    return this.read(wallet);
  }
}
export function alertPreferenceRoutes(auth:WalletReadAuth,service:AlertPreferences) {
  return async (path:string,body:unknown,bytes:Uint8Array,headers:Record<string,string|string[]|undefined>) => {
    const input=body&&typeof body==="object"&&!Array.isArray(body)?body as Record<string,unknown>:{};
    if(path==="/wallet/alert-settings/challenge") {
      try {if(typeof input.wallet!=="string"||typeof input.bodyHash!=="string"||!/^[a-f0-9]{64}$/.test(input.bodyHash))throw Error();const key=new PublicKey(input.wallet);if(key.toBase58()!==input.wallet||!PublicKey.isOnCurve(key.toBytes()))throw Error();}
      catch{return {status:400,body:{error:"Invalid alert settings challenge."}};}
      return {status:200,body:{challenge:await auth.issue(input.wallet as string,input.bodyHash as string)}};
    }
    const header=(key:string)=>typeof headers[key]==="string"?headers[key] as string:"";
    const browser = typeof input.action === "string" && ["read", "update", "push_subscribe", "push_unsubscribe"].includes(input.action) ? browserWallet(headers) : null;
    const wallet=browser?.alertProfile ?? await auth.authorize({wallet:header("x-wallet-public-key"),id:header("x-wallet-challenge"),signature:header("x-wallet-signature"),body:bytes,readToken:isWalletSessionRead(path,input.action)?header("x-wallet-read-session"):undefined});
    const forBrowser = async <T extends { wallet: string }>(result: Promise<T>) => {
      const data = await result;
      return browser ? { ...data, wallet: browser.wallet } : data;
    };
    if(!wallet)return {status:403,body:{error:"Alert settings ownership verification required."}};
    if(input.action==="read" && Object.keys(input).every(k=>k==="action"))return {status:200,body:await forBrowser(service.read(wallet))};
    if(input.action==="push_subscribe"&&Object.keys(input).length===4&&typeof input.endpoint==="string"&&typeof input.p256dh==="string"&&typeof input.auth==="string")try{return {status:200,body:await forBrowser(service.subscribe(wallet,input.endpoint,input.p256dh,input.auth))}}catch{return {status:400,body:{error:"Push subscription was rejected."}};}
    if(input.action==="push_unsubscribe"&&Object.keys(input).length===2&&typeof input.endpoint==="string")return {status:200,body:await forBrowser(service.unsubscribe(wallet,input.endpoint))};
    if(input.action==="update" && typeof input.cutoffAlerts==="boolean" && typeof input.qualityAlerts==="boolean" && (input.opportunityBudgetMicro===undefined || input.opportunityBudgetMicro===null || validOpportunityBudget(input.opportunityBudgetMicro)) && (input.minimumSurplusMicro===undefined || input.minimumSurplusMicro===null || typeof input.minimumSurplusMicro==="string" && /^\d{1,9}$/.test(input.minimumSurplusMicro)) && Object.keys(input).every(k=>["action","cutoffAlerts","qualityAlerts","opportunityBudgetMicro","minimumSurplusMicro","opportunityStrategy"].includes(k))) {
      const side = input.opportunityStrategy ?? "no";
      if (side !== "yes" && side !== "no" && side !== "both") return {status:400,body:{error:"Choose YES, NO, or either side."}};
      const budget=(input.opportunityBudgetMicro ?? null) as string|null, threshold=(input.minimumSurplusMicro ?? null) as string|null;
      if((budget===null)!==(threshold===null) || budget!==null && BigInt(threshold!)<=0n || budget!==null && BigInt(threshold!)>=BigInt(budget))return {status:400,body:{error:"Opportunity alerts need an allowed budget and a positive lower surplus threshold."}};
      return {status:200,body:await forBrowser(service.write(wallet,input.cutoffAlerts,input.qualityAlerts,budget,threshold,side))};
    }
    return {status:400,body:{error:"Provide read, or update with both alert settings."}};
  };
}
