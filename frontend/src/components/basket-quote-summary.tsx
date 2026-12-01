"use client";

import { useEffect, useState } from "react";
import { musdc, signedMusdc, surplusTone } from "@/lib/money";

export function BasketQuoteSummary({ spend, payout, protectedSurplus, optimisticSurplus, expiresAt }: {
  spend?: string | null; payout?: string | null; protectedSurplus?: string | null; optimisticSurplus?: string | null;
  expiresAt: number | null;
}) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (expiresAt === null) return;
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, 250);
    window.addEventListener("focus", update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, [expiresAt]);
  const seconds = expiresAt === null || now === null ? null : Math.ceil((expiresAt * 1000 - now) / 1000);
  const amount = (value: string | null | undefined, signed = false) => {
    const display = signed ? signedMusdc(value) : musdc(value);
    return display === null ? "Unavailable" : `${display} mUSDC`;
  };
  if (seconds !== null && seconds <= 0) return <p className="text-sm text-held">Quote expired.</p>;
  return (
    <div className="mt-3 space-y-2">
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div><dt>Spend</dt><dd>{amount(spend)}</dd></div>
        <div><dt>Lowest payout</dt><dd>{amount(payout)}</dd></div>
        <div><dt>Protected surplus</dt><dd className={surplusTone(protectedSurplus)}>{amount(protectedSurplus, true)}</dd></div>
        <div><dt>Optimistic surplus</dt><dd>{amount(optimisticSurplus, true)}</dd></div>
      </dl>
      <p className="text-xs text-muted">Lowest payout assumes all three legs meet their minimum fills and the market resolves normally.</p>
      <p className="text-xs text-muted">SOL fee and account rent · Measured before signing</p>
      {expiresAt !== null ? <p className="text-xs text-muted">Quote expires {seconds === null ? <time dateTime={new Date(expiresAt * 1000).toISOString()}>{new Date(expiresAt * 1000).toISOString().slice(11, 19)} UTC</time> : `in ${seconds}s`}</p> : null}
    </div>
  );
}
