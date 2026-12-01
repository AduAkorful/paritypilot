"use client";

import Link from "next/link";
import { HundredLine } from "@/components/hundred-line";
import { Shell } from "@/components/shell";
import { inland, quote } from "@/lib/demo";
import { usePrototype, type Board } from "@/components/prototype-state";

const others = [
  {
    href: "/market/inland",
    name: "Inland",
    figure: inland.protected,
    tone: "text-short",
    reason: "Protected surplus is negative, so it stays off the rehearsal.",
  },
  {
    href: "/market/kiln",
    name: "Kiln",
    figure: "Held",
    tone: "text-held",
    reason: "The quote is older than 5 seconds, so the prices stay hidden.",
  },
  {
    href: "/market/marsh",
    name: "Marsh",
    figure: "—",
    tone: "",
    reason: "Suspended. There is no quote to size.",
  },
];

export function ScannerBoard() {
  const { board, setBoard } = usePrototype();
  return (
    <Shell current="Scanner" step="board">
      {board === "current" ? <HarbourChoice /> : null}
      {board === "empty" ? <EmptyRank /> : null}
      {board === "unavailable" ? <MissingBoard /> : null}
      <details className="mt-8 max-w-3xl text-sm text-muted">
        <summary className="cursor-pointer">Preview another board</summary>
        <label className="mt-3 flex items-center gap-2">
          Board
          <select
            value={board}
            onChange={(event) => setBoard(event.target.value as Board)}
            className="rounded-lg border border-line bg-paper px-2 py-1 text-ink"
          >
            <option value="current">Harbour qualifies</option>
            <option value="unavailable">Catalog missing</option>
            <option value="empty">Nothing qualifies</option>
          </select>
        </label>
      </details>
    </Shell>
  );
}

function HarbourChoice() {
  return (
    <div className="max-w-3xl">
      <section className="panel rounded-[28px] p-6 sm:p-8">
        <p className="text-sm text-muted">The market you rehearse</p>
        <h1 className="mt-2 text-4xl font-medium tracking-tight">Harbour</h1>
        <p className="mt-4 max-w-xl text-sm leading-6">
          You buy NO on North, East, and West. One berth is assigned. That YES pays, and the other two NO positions pay you. At the catalog budget of {quote.budget} mUSDC, the protected surplus is still positive.
        </p>
        <p className="mt-8 font-mono text-5xl tracking-tight text-surplus">+{quote.protected}</p>
        <p className="mt-2 max-w-xl text-sm text-muted">
          Protected surplus, {quote.protectedBps} bps. Optimistic surplus is <span className="text-ink">+{quote.optimistic}</span>. It is shown beside this number and does not put Harbour here.
        </p>
        <div className="mt-6">
          <HundredLine prices={[34, 33, 35]} size="row" />
        </div>
        <Link href="/market/harbour" className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">
          Read Harbour
        </Link>
      </section>

      <section className="mt-8">
        <h2 className="text-sm text-muted">These three are not the rehearsal</h2>
        <ul className="mt-2">
          {others.map((item) => (
            <li key={item.name} className="border-t border-line">
              <Link href={item.href} className="grid gap-1 py-4 sm:grid-cols-[8rem_7rem_1fr] sm:items-baseline sm:gap-4">
                <span>{item.name}</span>
                <span className={`font-mono ${item.tone}`}>{item.figure}</span>
                <span className="text-sm text-muted">{item.reason}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function EmptyRank() {
  return (
    <div className="max-w-3xl">
      <h1 className="text-3xl font-medium">Nothing qualifies</h1>
      <p className="mt-3 max-w-xl text-sm leading-6 text-muted">
        The markets are still listed. None of them has a positive protected surplus, so there is no rehearsal to open.
      </p>
      <ul className="mt-6">
        <li className="flex items-baseline justify-between gap-4 border-t border-line py-3">
          <span>Harbour</span>
          <span className="font-mono text-sm text-muted">Unranked</span>
        </li>
        {others.map((item) => (
          <li key={item.name} className="flex items-baseline justify-between gap-4 border-t border-line py-3">
            <span>{item.name}</span>
            <span className={`font-mono text-sm ${item.tone}`}>{item.figure}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MissingBoard() {
  return (
    <div className="max-w-3xl">
      <h1 className="text-3xl font-medium">The board is missing</h1>
      <p className="mt-3 max-w-xl text-sm leading-6 text-muted">
        The catalog did not load. This is not an empty ranking, and it is not a surplus of zero. There are no markets to open.
      </p>
    </div>
  );
}
