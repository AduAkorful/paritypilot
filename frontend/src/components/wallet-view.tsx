"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useAppWallet } from "@/components/providers";
import { Shell } from "@/components/shell";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { safeFrom } from "@/lib/rows";
import { BROWSER_WALLETS_ENABLED } from "@/wallet/browser-wallets";

export function WalletView() {
  const from = safeFrom(useSearchParams().get("from"));
  const { session } = useAppWallet();
  const wrongNetwork = session?.connectionState === "wrong_network";
  return (
    <Shell current="Wallet">
      <Link href={from} className="crumb"><span aria-hidden="true">←</span> Back</Link>
      <div className="card ac-wallet-page">
        <p className="ac-eyebrow">Solana Devnet · test funds only</p>
        <h1 className="title2">{wrongNetwork ? "Switch to Solana Devnet" : session ? "Your wallet" : BROWSER_WALLETS_ENABLED ? "Connect a wallet" : "Start with a Guest wallet"}</h1>
        <p className="ac-p">
          {wrongNetwork ? "Your wallet is on another network. Open it to switch to Devnet and check again."
            : session ? BROWSER_WALLETS_ENABLED ? "See your Devnet balances, get test funds, switch wallet or disconnect." : "See your Devnet balances, get test funds, or export the key."
            : BROWSER_WALLETS_ENABLED ? "Use a Solana wallet you already have, or create a Guest wallet in this browser to try a basket with test funds."
            : "Create a Guest wallet in this browser to buy baskets with test funds. This browser keeps it, so you use the same wallet each visit."}
        </p>
        <WalletDialogButton className="btn btn-primary ac-wide" initialOpen next={continueHref(from)}>Open wallet</WalletDialogButton>
        {BROWSER_WALLETS_ENABLED ? <p className="ac-fine">Connecting shares your wallet address and nothing else. Nothing is sent without your approval.</p> : null}
      </div>
    </Shell>
  );
}

/** Where the dialog's Continue button goes. Sizing and review now live in the buy ticket on the market page. */
function continueHref(from: string): string {
  const url = new URL(from, "http://127.0.0.1");
  const sized = url.pathname.match(/^\/size\/([^/?]+)/);
  const group = sized ? decodeURIComponent(sized[1] ?? "") : url.pathname === "/review" ? url.searchParams.get("group") : null;
  if (!group) return from;
  const query = new URLSearchParams();
  const budget = url.searchParams.get("budget");
  if (budget && /^\d+$/.test(budget)) query.set("budget", budget);
  if (url.searchParams.get("strategy") === "yes") query.set("strategy", "yes");
  const search = query.toString();
  return `/market/${encodeURIComponent(group)}${search ? `?${search}` : ""}`;
}
