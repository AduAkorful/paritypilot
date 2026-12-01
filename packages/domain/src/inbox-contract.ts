export type NotificationItem = {
  id: string;
  wallet: string;
  eventKey: string;
  kind: string;
  severity: string;
  title: string;
  message: string;
  href: string;
  createdAt: string;
  readAt: string | null;
};
export type WalletInbox = { wallet: string; notifications: NotificationItem[]; unread: number; nextCursor: string | null };
export type InboxAcknowledgement = { wallet: string; updated: number };
export type AlertSettings = { cutoffAlerts: boolean; qualityAlerts: boolean };
export type WalletAlerts = AlertSettings & { wallet: string };
