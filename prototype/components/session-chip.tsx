"use client";

import Link from "next/link";
import { usePrototype } from "@/components/prototype-state";

export function SessionChip() {
  const { wallet } = usePrototype();
  if (wallet.kind !== "guest") return null;
  return (
    <Link href="/wallet" className="font-mono text-[11px] text-muted">
      Guest
    </Link>
  );
}
