"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { DEFAULT_BUDGET_MICRO, type ScannerCatalog } from "@paritypilot/domain";
import { HundredLine, OutcomeMarks } from "@/components/hundred-line";
import { Shell } from "@/components/shell";
import { backendUrl } from "@/lib/backend";
import { yesPercent } from "@/lib/money";
import { linePrices, showPrices } from "@/lib/rows";
import { readScannerCatalog } from "@/scanner/client";

const quiet = "rounded-2xl border border-line px-4 py-3 text-sm";
const action = "rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";

export function TourView() {
  const [catalog, setCatalog] = useState<ScannerCatalog | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    const configured = backendUrl();
    if (!configured.ok) return;
    const ctrl = new AbortController();
    readScannerCatalog({ backend: configured.origin, budgetMicro: DEFAULT_BUDGET_MICRO, signal: ctrl.signal })
      .then(setCatalog)
      .catch((error: unknown) => { if (!ctrl.signal.aborted) setFailed(error instanceof Error ? error.message : "The catalog is unavailable."); });
    return () => ctrl.abort();
  }, []);
  const configured = backendUrl();
  const row = catalog?.protectedRanking[0] ?? null;
  const visible = row ? showPrices(row) : false;
  return (
    <Shell current="Scanner" step="market" connection={catalog?.connection} group={row ? { address: row.groupAddress, name: row.name } : null}>
      <section>
        <h1 className="text-4xl font-medium tracking-tight">{row ? `${row.name}’s three outcomes` : "Three outcomes"}</h1>
        <p className="mt-2 max-w-xl text-sm text-muted">{row ? `${row.outcomeLabels.join(", ")}. The mark at 100 stays fixed while the prices draw in.` : "The mark at 100 stays fixed. Prices appear when a market ranks."}</p>
        <div className="mt-5 max-w-3xl">
          <HundredLine prices={row ? linePrices(row) : null} muted={Boolean(row && !visible)} size="chart" draw />
        </div>
        {row && visible && row.yesPrices ? (
          <div className="mt-4"><OutcomeMarks names={row.outcomeLabels} percents={row.yesPrices.map(yesPercent)} /></div>
        ) : null}
        {!configured.ok ? <p className="mt-4 text-sm text-muted">{configured.reason}</p> : null}
        {failed ? <p className="mt-4 text-sm text-held">{failed}</p> : null}
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/scanner" className={quiet}>Skip</Link>
          <Link href={row ? `/market/${row.groupAddress}` : "/scanner"} className={action}>Continue</Link>
        </div>
      </section>
    </Shell>
  );
}
