"use client";

import { useEffect, useState } from "react";
import { musdc, signedMusdc, surplusTone } from "@/lib/money";

export function BasketQuoteSummary({ spend, payout, protectedSurplus, optimisticSurplus, expiresAt, status }: {
  spend?: string | null; payout?: string | null; protectedSurplus?: string | null; optimisticSurplus?: string | null;
  expiresAt: number | null; status?: string;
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
  const unavailable = status ?? (seconds !== null && seconds <= 0 ? "Quote expired. Waiting for a fresh price." : undefined);
  const amount = (value: string | null | undefined, signed = false) => {
    if (unavailable) return "Unavailable";
    const display = signed ? signedMusdc(value) : musdc(value);
    return display === null ? "Unavailable" : `${display} mUSDC`;
  };
  return (
    <div className="mt-4 space-y-2">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-4 text-sm sm:grid-cols-4">
        <div><dt className="text-muted">Protected surplus</dt><dd className={`mt-1 font-mono ${surplusTone(unavailable ? null : protectedSurplus)}`}>{amount(protectedSurplus, true)}</dd></div>
        <div><dt className="text-muted">Optimistic surplus</dt><dd className="mt-1 font-mono">{amount(optimisticSurplus, true)}</dd></div>
        <div><dt className="text-muted">Spend</dt><dd className="mt-1 font-mono">{amount(spend)}</dd></div>
        <div><dt className="text-muted">Lowest payout</dt><dd className="mt-1 font-mono">{amount(payout)}</dd></div>
      </dl>
      <p className="text-xs text-muted">Lowest payout assumes all three legs meet their minimum fills and the market resolves normally.</p>
      <p className="text-xs text-muted">Quoted protocol fees are included in the spend and payout figures.</p>
      <p className="text-xs text-muted">SOL fee and account rent · Measured before signing</p>
      {unavailable ? <p className="text-xs text-muted">{unavailable}</p> : expiresAt !== null ? <p className="text-xs text-muted">Quote expires {seconds === null ? <time dateTime={new Date(expiresAt * 1000).toISOString()}>{new Date(expiresAt * 1000).toISOString().slice(11, 19)} UTC</time> : `in ${seconds}s`}</p> : null}
    </div>
  );
}
