import { PrismaClient } from "@prisma/client";
import webpush from "web-push";

/** Sends only queued notices that remain inside the quote's five-second freshness window. */
export class PushDelivery {
  private readonly vapidReady: boolean;
  constructor(private readonly db: PrismaClient) {
    const publicKey=process.env.VAPID_PUBLIC_KEY, privateKey=process.env.VAPID_PRIVATE_KEY, subject=process.env.VAPID_SUBJECT;
    this.vapidReady=Boolean(publicKey&&privateKey&&subject);
    if(this.vapidReady) webpush.setVapidDetails(subject!,publicKey!,privateKey!);
  }
  async run(now=new Date()) {
    if(!this.vapidReady) return {sent:0,expired:0,failed:0};
    await this.db.pushDelivery.updateMany({where:{state:"sending",leaseUntil:{lte:now},attempts:{lt:3},expiresAt:{gt:now}},data:{state:"pending",leaseUntil:null}});
    await this.db.pushDelivery.updateMany({where:{state:"sending",leaseUntil:{lte:now},attempts:{gte:3}},data:{state:"failed",leaseUntil:null}});
    const expired=await this.db.pushDelivery.updateMany({where:{state:{in:["pending","sending"]},expiresAt:{lte:now}},data:{state:"expired",leaseUntil:null}});
    const jobs=await this.db.pushDelivery.findMany({where:{state:"pending",expiresAt:{gt:now},nextAttemptAt:{lte:now},attempts:{lt:3}},orderBy:{createdAt:"asc"},take:50});
    let sent=0,failed=0;
    for(const job of jobs){
      const claimAt=new Date();
      const claimed=await this.db.pushDelivery.updateMany({where:{id:job.id,state:"pending",expiresAt:{gt:claimAt},nextAttemptAt:{lte:claimAt}},data:{state:"sending",attempts:{increment:1},leaseUntil:new Date(claimAt.getTime()+30_000)}});
      if(!claimed.count)continue;
      const attempts=job.attempts+1;
      const subscription=await this.db.walletPushSubscription.findUnique({where:{id:job.subscriptionId}});
      if(!subscription){await this.db.pushDelivery.updateMany({where:{id:job.id,state:"sending"},data:{state:"failed",leaseUntil:null}});failed++;continue;}
      try{
        const sendAt=new Date(),ttl=Math.floor((job.expiresAt.getTime()-sendAt.getTime())/1000);
        if(ttl<=0){await this.db.pushDelivery.updateMany({where:{id:job.id,state:"sending"},data:{state:"expired",leaseUntil:null}});continue;}
        await webpush.sendNotification({endpoint:subscription.endpoint,keys:{p256dh:subscription.p256dh,auth:subscription.auth}},job.payload,{TTL:ttl});
        await this.db.pushDelivery.updateMany({where:{id:job.id,state:"sending"},data:{state:"sent",attempts,leaseUntil:null}});sent++;
      }catch(error){
        const status=typeof error==="object"&&error!==null&&"statusCode" in error?Number(error.statusCode):0;
        if(status===404||status===410){await this.db.walletPushSubscription.delete({where:{id:subscription.id}});await this.db.pushDelivery.updateMany({where:{id:job.id,state:"sending"},data:{state:"failed",attempts,leaseUntil:null}});failed++;continue;}
        const delay=Math.min(2**attempts,4);
        const retryAt=new Date(now.getTime()+delay*1000);
        await this.db.pushDelivery.updateMany({where:{id:job.id,state:"sending"},data:{attempts,leaseUntil:null,state:retryAt<job.expiresAt&&attempts<3?"pending":"failed",nextAttemptAt:retryAt}});
        failed++;
      }
    }
    return {sent,expired:expired.count,failed};
  }
}
