"use client";

import { useEffect, useRef } from "react";
import type { WalletKind } from "@paritypilot/domain/wallet";
import { useAppWallet } from "@/components/providers";

/** Session checks for requests that outlive the render where they started. */
export function useLiveWallet() {
  const wallet = useAppWallet();
  const sessionRef = useRef(wallet.session);
  useEffect(() => {
    sessionRef.current = wallet.session;
  });
  const matches = (publicKey: string, kind: WalletKind) => () =>
    sessionRef.current?.publicKey === publicKey && sessionRef.current.kind === kind;
  return { wallet, matches };
}
