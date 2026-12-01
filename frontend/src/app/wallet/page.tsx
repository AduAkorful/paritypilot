import type { Metadata } from "next";
import { Suspense } from "react";
import { Shell } from "@/components/shell";
import { WalletView } from "@/components/wallet-view";

export const metadata: Metadata = { title: "Wallet" };

export default function Page() {
  return (
    <Suspense fallback={<Shell current="Wallet" step="key"><p className="text-sm text-muted">Reading the wallet.</p></Shell>}>
      <WalletView />
    </Suspense>
  );
}
