"use client";

import Link from "next/link";
import { useAppWallet } from "@/components/providers";

export function SessionChip() {
  const { session } = useAppWallet();
  if (session?.kind !== "guest") return null;
  return (
    <Link href="/wallet" className="font-mono text-[11px] text-muted">
      Guest
    </Link>
  );
}
