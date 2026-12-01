"use client";

import Link from "next/link";
import { useState } from "react";
import { Shell } from "@/components/shell";
import { usePrototype, type SizableId } from "@/components/prototype-state";
import { outcomes } from "@/lib/demo";
import type { MarketId } from "@/lib/markets";
import { formatMicro, harbourAt, inlandAt, PRESETS, readSize } from "@/lib/sizing";

const reasons = {
  empty: "Enter an amount.",
  format: "Use a number of mUSDC.",
  decimals: "Use at most 6 decimal places.",
  zero: "A size needs a positive amount.",
  cap: "Sizing stops at 100.000000 mUSDC.",
};

export function SizeView({ id }: { id: MarketId }) {
  if (id === "kiln") return <Held />;
  if (id === "marsh") return <Unavailable />;
  return <Sizable id={id} />;
}

function Sizable({ id }: { id: SizableId }) {
  const { budget, setBudget, life, expire, refresh, wallet } = usePrototype();
  const [draft, setDraft] = useState("");
  const [reason, setReason] = useState<string | null>(null);
  const expired = life[id] === "expired";
  const harbour = harbourAt(budget);
  const inland = inlandAt(budget);
  const figureKey = `${id}-${budget.toString()}-${life[id]}`;

  const apply = (next: bigint) => {
    setBudget(next);
    setReason(null);
    setDraft("");
  };

  const next =
    id !== "harbour" ? null : wallet.kind === "guest" && !expired ? (
      <Link href="/review" className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">
        Continue to the rehearsal
      </Link>
    ) : (
      <Link href={`/wallet?from=/size/${id}`} className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">
        {wallet.kind === "guest" ? "Open the key" : "Create a guest key"}
      </Link>
    );

  return (
    <Shell current="Market" step={id === "harbour" ? "size" : "board"}>
      <div className="max-w-3xl">
        <h1 className="text-4xl font-medium tracking-tight">
          {id === "harbour" ? "Split it across North, East, and West" : "Inland stays off the rehearsal"}
        </h1>

        <div role="group" aria-label="Budget presets" className="mt-6 flex flex-wrap gap-2">
          {PRESETS.map((preset) => (
            <button
              key={preset.toString()}
              type="button"
              aria-pressed={budget === preset}
              onClick={() => apply(preset)}
              className={`rounded-full border px-3 py-1.5 font-mono text-sm ${
                budget === preset ? "border-rule text-ink" : "border-line text-muted"
              }`}
            >
              {formatMicro(preset)}
            </button>
          ))}
        </div>
        <form
          className="mt-4 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const parsed = readSize(draft);
            if (!parsed.ok) {
              setReason(reasons[parsed.reason]);
              return;
            }
            apply(parsed.micro);
            setDraft("");
          }}
        >
          <label className="min-w-0 flex-1">
            <span className="text-sm text-muted">Custom, up to 100.000000</span>
            <input
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setReason(null);
              }}
              inputMode="decimal"
              placeholder="0.000000"
              className="mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2 font-mono text-sm text-ink placeholder:text-muted"
            />
          </label>
          <button type="submit" className="rounded-xl border border-line px-3 py-2 text-sm">
            Use this size
          </button>
        </form>
        {reason ? <p className="mt-2 text-sm text-held">{reason}</p> : null}

        {expired ? (
          <div className="mt-8">
            <p className="font-mono text-5xl tracking-tight text-held">Quote expired</p>
            <p className="mt-3 max-w-xl text-sm text-muted">Spend and surplus are withheld. Nothing here is zero.</p>
            <button type="button" className="mt-6 rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper" onClick={() => refresh(id)}>
              Refresh the quote
            </button>
          </div>
        ) : id === "harbour" ? (
          <div key={figureKey} className="figure-settle">
            <Split quote={harbour} />
            <p className="mt-8 font-mono text-5xl tracking-tight text-surplus">{formatMicro(harbour.protected, "plus")}</p>
            <p className="mt-2 max-w-xl text-sm leading-6 text-muted">
              If the most expensive leg misses its minimum, the other two still clear {formatMicro(budget)} by this much. Optimistic surplus is <span className="text-ink">{formatMicro(harbour.optimistic, "plus")}</span>.
            </p>
            {wallet.kind === "guest" ? (
              <p className="mt-3 font-mono text-xs text-muted">
                SOL {wallet.balances === "unavailable" || wallet.refused ? "unavailable" : "0.000000"} · mUSDC{" "}
                {wallet.balances === "unavailable" || wallet.refused ? "unavailable" : "0.000000"}
              </p>
            ) : null}
            {next}
          </div>
        ) : (
          <div key={figureKey} className="figure-settle mt-8">
            <p className="font-mono text-5xl tracking-tight text-short">{formatMicro(inland.protected)}</p>
            <p className="mt-2 max-w-xl text-sm leading-6 text-muted">
              Protected surplus at {formatMicro(budget)}. Optimistic surplus is <span className="text-ink">{formatMicro(inland.optimistic, "plus")}</span>. Leg floors are not on this record, so they are not shown as zero.
            </p>
            <Link href="/market/harbour" className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">
              Back to Harbour
            </Link>
          </div>
        )}

        {!expired && id === "harbour" ? (
          <details className="mt-10 text-sm text-muted">
            <summary className="cursor-pointer text-ink">Every figure, and an expired-quote preview</summary>
            <HarbourListing quote={harbour} figureKey={figureKey} />
            <ul className="mt-4 space-y-1">
              {outcomes.map((item) => (
                <li key={item.name} className="flex justify-between gap-4 font-mono">
                  <span className="font-sans">{item.name} YES</span>
                  <span>{item.yes}%</span>
                </li>
              ))}
            </ul>
            <p className="mt-3">These YES prices do not change when the size changes. Fresh · 2 seconds old · 5 seconds left · clock paused.</p>
            <button type="button" className="mt-4 text-rule" onClick={() => expire(id)}>
              Preview an expired quote
            </button>
          </details>
        ) : null}
      </div>
    </Shell>
  );
}

function Split({ quote }: { quote: ReturnType<typeof harbourAt> }) {
  return (
    <figure className="mt-8">
      <div className="flex h-2 gap-1" aria-hidden>
        {quote.rows.map((row) => (
          <div key={row.name} className="rounded-full bg-ink" style={{ flexGrow: Number(row.spend), flexBasis: 0 }} />
        ))}
      </div>
      <figcaption>
        <ol className="mt-3">
          {quote.rows.map((row) => (
            <li key={row.name} className="flex items-baseline justify-between gap-4 border-t border-line py-3">
              <span>
                {row.name} <span className="text-muted">NO</span>
              </span>
              <span className="font-mono text-lg">{formatMicro(row.spend)}</span>
            </li>
          ))}
        </ol>
        <p className="flex items-baseline justify-between gap-4 border-t border-line py-3">
          <span className="text-sm text-muted">mUSDC</span>
          <span className="font-mono text-2xl">{formatMicro(quote.spend)}</span>
        </p>
      </figcaption>
    </figure>
  );
}

function HarbourListing({
  quote,
  figureKey,
}: {
  quote: ReturnType<typeof harbourAt>;
  figureKey: string;
}) {
  return (
    <div key={figureKey} className="figure-settle">
      <div className="mt-6 hidden grid-cols-5 gap-2 font-mono text-[11px] text-muted sm:grid">
        <span>Leg</span>
        <span className="text-right">Spend</span>
        <span className="text-right">Fee</span>
        <span className="text-right">Expected NO</span>
        <span className="text-right">Minimum NO</span>
      </div>
      <ul className="mt-2 sm:hidden">
        {quote.rows.map((row) => (
          <li key={row.name} className="border-t border-line py-3">
            <p>{row.name}</p>
            <dl className="mt-1 space-y-1 font-mono text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-muted">Spend</dt>
                <dd>{formatMicro(row.spend)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted">Fee</dt>
                <dd>{formatMicro(row.fee)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted">Expected NO</dt>
                <dd>{formatMicro(row.expected)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted">Minimum NO</dt>
                <dd>{formatMicro(row.minimum)}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
      <div className="hidden sm:block">
        {quote.rows.map((row) => (
          <div key={row.name} className="grid grid-cols-5 gap-2 border-t border-line py-2 font-mono text-sm">
            <span className="font-sans">{row.name}</span>
            <span className="text-right">{formatMicro(row.spend)}</span>
            <span className="text-right">{formatMicro(row.fee)}</span>
            <span className="text-right">{formatMicro(row.expected)}</span>
            <span className="text-right">{formatMicro(row.minimum)}</span>
          </div>
        ))}
      </div>
      <p className="mt-4 text-sm text-muted">
        Spend is the mUSDC for that leg. Minimum NO is the floor used for the protected surplus. Expected NO is the optimistic fill.
      </p>
      <dl className="mt-3 space-y-2 border-t border-line pt-3 font-mono text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Spend</dt>
          <dd>{formatMicro(quote.spend)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Fees</dt>
          <dd>{formatMicro(quote.fees)}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Protected</dt>
          <dd className="text-surplus">
            {formatMicro(quote.protected, "plus")} · {quote.bps.toString()} bps
          </dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Optimistic</dt>
          <dd>{formatMicro(quote.optimistic, "plus")}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Cancellation floor</dt>
          <dd>{formatMicro(quote.cancellation)}</dd>
        </div>
      </dl>
    </div>
  );
}

function Held() {
  return (
    <Shell current="Market" step="board">
      <div className="max-w-xl">
        <h1 className="text-4xl font-medium tracking-tight">Kiln has no size</h1>
        <p className="mt-6 font-mono text-5xl text-held">Held</p>
        <p className="mt-3 text-sm text-muted">Figures stay hidden. Refresh does not replace them with the last numbers or with zero.</p>
        <Link href="/market/harbour" className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">
          Back to Harbour
        </Link>
      </div>
    </Shell>
  );
}

function Unavailable() {
  return (
    <Shell current="Market" step="board">
      <div className="max-w-xl">
        <h1 className="text-4xl font-medium tracking-tight">Marsh cannot be sized</h1>
        <p className="mt-6 font-mono text-5xl">—</p>
        <p className="mt-3 text-sm text-muted">Marsh is suspended. There is no quote to size.</p>
        <Link href="/market/harbour" className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">
          Back to Harbour
        </Link>
      </div>
    </Shell>
  );
}
