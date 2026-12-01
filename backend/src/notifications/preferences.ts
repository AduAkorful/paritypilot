import type { WalletAlerts } from "@paritypilot/domain";
import type { PrismaClient } from "@prisma/client";
import { PublicKey } from "@solana/web3.js";
import type { WalletReadAuth } from "../wallet-auth/auth.js";
export class AlertPreferences {
  constructor(private readonly db: PrismaClient) {}
  async read(wallet: string): Promise<WalletAlerts> {
    const row=await this.db.walletAlertPreference.findUnique({where:{wallet}});
    return {wallet,cutoffAlerts:row?.cutoffAlerts??true,qualityAlerts:row?.qualityAlerts??true};
  }
  async write(wallet:string, cutoffAlerts:boolean, qualityAlerts:boolean): Promise<WalletAlerts> {
    const row=await this.db.walletAlertPreference.upsert({where:{wallet},create:{wallet,cutoffAlerts,qualityAlerts},update:{cutoffAlerts,qualityAlerts}});
    return {wallet,cutoffAlerts:row.cutoffAlerts,qualityAlerts:row.qualityAlerts};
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
    const wallet=await auth.authorize({wallet:header("x-wallet-public-key"),id:header("x-wallet-challenge"),signature:header("x-wallet-signature"),body:bytes});
    if(!wallet)return {status:403,body:{error:"Alert settings ownership verification required."}};
    if(input.action==="read" && Object.keys(input).every(k=>k==="action"))return {status:200,body:await service.read(wallet)};
    if(input.action==="update" && typeof input.cutoffAlerts==="boolean" && typeof input.qualityAlerts==="boolean" && Object.keys(input).every(k=>["action","cutoffAlerts","qualityAlerts"].includes(k)))return {status:200,body:await service.write(wallet,input.cutoffAlerts,input.qualityAlerts)};
    return {status:400,body:{error:"Provide read, or update with both alert settings."}};
  };
}
