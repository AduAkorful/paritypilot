import type { AlertSettings, InboxAcknowledgement, WalletAlerts, WalletInbox } from "@paritypilot/domain";
import { requestAlertSettings } from "./alert-settings-auth";
import { requestNotifications } from "./notification-auth";

type Session = Omit<Parameters<typeof requestNotifications>[0], "body"> & { isCurrent: () => boolean };

async function walletCall<T extends { wallet: string }>(
  session: Session, body: Record<string, unknown>, request: typeof requestNotifications,
): Promise<T> {
  function assertCurrent() {
    if (session.signal.aborted || !session.isCurrent()) throw new Error("Wallet session changed.");
  }
  assertCurrent();
  const sign = async (message: string) => {
    assertCurrent();
    const signature = await session.sign(message);
    assertCurrent();
    return signature;
  };
  const result = await request({ ...session, body, sign }) as T;
  if (session.signal.aborted || !session.isCurrent() || result?.wallet !== session.wallet) {
    throw new Error("Response no longer matches the wallet session.");
  }
  return result;
}

export function readWalletInbox(session: Session, cursor?: string): Promise<WalletInbox> {
  return walletCall(session, { action: "list", cursor }, requestNotifications);
}

export function acknowledgeInboxItems(session: Session, ids: string[]): Promise<InboxAcknowledgement> {
  return walletCall(session, { action: "mark_read", ids }, requestNotifications);
}

export function readAlertPreferences(session: Session): Promise<WalletAlerts> {
  return walletCall(session, { action: "read" }, requestAlertSettings);
}

export function saveAlertPreferences(session: Session, settings: AlertSettings): Promise<WalletAlerts> {
  return walletCall(session, { action: "update", cutoffAlerts: settings.cutoffAlerts, qualityAlerts: settings.qualityAlerts, opportunityBudgetMicro: settings.opportunityBudgetMicro, minimumSurplusMicro: settings.minimumSurplusMicro, opportunityStrategy: settings.opportunityStrategy ?? "no" }, requestAlertSettings);
}
export function updatePushSubscription(session:Session,action:"push_subscribe"|"push_unsubscribe",subscription:PushSubscription|null):Promise<WalletAlerts>{
  if(action==="push_subscribe"&&!subscription)throw new Error("Browser push subscription is required.");
  const raw=subscription?.toJSON();
  return walletCall(session,{action,...(raw?.endpoint?{endpoint:raw.endpoint}:{}),...(raw?.keys?{p256dh:raw.keys.p256dh,auth:raw.keys.auth}:{})},requestAlertSettings);
}
