"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Shell } from "@/components/shell";
import { WalletDialogButton } from "@/components/wallet-dialog";
import { safeFrom } from "@/lib/rows";

const action = "w-full rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";

export function WalletView() {
  const from = safeFrom(useSearchParams().get("from"));
  return (
    <Shell current="Wallet" step="key">
      <div className="mx-auto w-full max-w-md">
        <WalletDialogButton className={action} initialOpen next={reviewHref(from)}>Open wallet</WalletDialogButton>
        <Link href={from} className="mt-5 block text-sm text-rule">Back</Link>
      </div>
    </Shell>
  );
}

function reviewHref(from: string): string {
  const match = from.match(/^\/size\/([^/?]+)/);
  const params = new URL(from, "http://127.0.0.1").searchParams;
  const budget = params.get("budget");
  if (from.startsWith("/review?")) return from;
  if (!match) return from;
  const query = new URLSearchParams({ group: decodeURIComponent(match[1] ?? "") });
  if (budget && /^\d+$/.test(budget)) query.set("budget", budget);
  if (params.get("strategy") === "yes") query.set("strategy", "yes");
  return `/review?${query}`;
}
