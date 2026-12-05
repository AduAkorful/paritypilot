import type { Metadata } from "next";
import { Suspense } from "react";
import { Shell } from "@/components/shell";
import { WalletView } from "@/components/wallet-view";

export const metadata: Metadata = { title: "Wallet" };

export default function Page() {
  return (
    <Suspense fallback={<Shell current="Wallet"><p className="muted" role="status">Reading the wallet.</p></Shell>}>
      <WalletView />
    </Suspense>
  );
}
