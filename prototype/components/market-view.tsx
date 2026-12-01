import Link from "next/link";
import { ExplorerNote } from "@/components/explorer-note";
import { HundredLine, OutcomeMark } from "@/components/hundred-line";
import { Shell } from "@/components/shell";
import { inland, kilnGhost, outcomes, quote } from "@/lib/demo";
import type { MarketId } from "@/lib/markets";

export function MarketView({ id }: { id: MarketId }) {
  if (id === "harbour") return <Harbour />;
  if (id === "inland") return <Inland />;
  if (id === "kiln") return <Kiln />;
  return <Marsh />;
}

function Harbour() {
  return (
    <Shell current="Market" step="harbour">
      <div className="max-w-3xl">
        <p className="text-sm text-muted">Harbour</p>
        <h1 className="mt-2 text-4xl font-medium tracking-tight">Which berth is assigned?</h1>
        <p className="mt-4 max-w-xl text-base leading-7">
          You hold NO on North, East, and West. Exactly one berth is assigned. That YES pays. The other two NO positions pay you.
        </p>

        <ol className="mt-8 divide-y divide-line border-y border-line">
          {outcomes.map((item) => (
            <li key={item.name} className="grid grid-cols-[auto_1fr_auto] items-center gap-4 py-5">
              <OutcomeMark mark={item.mark} />
              <div>
                <p className="text-lg">{item.name}</p>
                <p className="text-sm text-muted">You buy NO</p>
              </div>
              <p className="text-right">
                <span className="font-mono text-2xl">{item.yes}</span>
                <span className="block font-mono text-[11px] text-muted">% YES</span>
              </p>
            </li>
          ))}
        </ol>

        <section className="mt-8">
          <p className="font-mono text-5xl tracking-tight text-surplus">+{quote.protected}</p>
          <p className="mt-2 max-w-xl text-sm leading-6 text-muted">
            Protected surplus at {quote.budget} mUSDC. Optimistic surplus is <span className="text-ink">+{quote.optimistic}</span>. The optimistic figure sits beside this one and does not decide the board.
          </p>
          <Link href="/size/harbour" className="mt-6 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">
            Choose the size
          </Link>
        </section>

        <details className="mt-10 text-sm text-muted">
          <summary className="cursor-pointer text-ink">Rules, history, and the rehearsal shortcut</summary>
          <dl className="mt-4 max-w-xl space-y-4">
            <div>
              <dt className="text-ink">Normal resolution</dt>
              <dd>Exactly one berth is assigned. That YES pays. The other two NO positions pay.</dd>
            </div>
            <div>
              <dt className="text-ink">Cancellation</dt>
              <dd>If no berth is assigned, each NO position pays its tokens. The floor at this quote is {quote.cancellation}.</dd>
            </div>
            <div>
              <dt className="text-ink">Authority</dt>
              <dd className="font-mono text-xs">Harbour resolver · simulated</dd>
            </div>
            <div>
              <dt className="text-ink">Blocker</dt>
              <dd>Public trading is off.</dd>
            </div>
          </dl>
          <div className="mt-4">
            <HundredLine prices={[34, 33, 35]} size="row" />
          </div>
          <ExplorerNote />
          <p className="mt-4 max-w-xl">
            Collected history has a gap, and this window is truncated. The current quote does not fill the hole.
          </p>
          <div className="mt-4 flex flex-wrap gap-4">
            <Link href="/quality" className="text-rule">
              Open the quality series
            </Link>
            <Link href="/review" className="text-rule">
              Open the rehearsal
            </Link>
          </div>
        </details>
      </div>
    </Shell>
  );
}

function Inland() {
  const names = ["Upper", "Middle", "Lower"];
  return (
    <Shell current="Market" step="board">
      <div className="max-w-3xl">
        <p className="text-sm text-muted">Comparison</p>
        <h1 className="mt-2 text-4xl font-medium tracking-tight">{inland.question}</h1>
        <p className="mt-6 font-mono text-5xl tracking-tight text-short">{inland.protected}</p>
        <p className="mt-2 max-w-xl text-sm leading-6 text-muted">
          Protected surplus. Optimistic surplus is <span className="text-ink">{inland.optimistic}</span>. A positive optimistic figure does not put Inland on the rehearsal.
        </p>
        <div className="mt-6">
          <HundredLine prices={inland.prices} size="row" />
        </div>
        <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {names.map((name) => (
            <li key={name}>
              {name} <span className="font-mono text-muted">40% YES</span>
            </li>
          ))}
        </ul>
        <Link href="/market/harbour" className="mt-8 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">
          Back to Harbour
        </Link>
        <details className="mt-8 text-sm text-muted">
          <summary className="cursor-pointer">Why the size page still exists</summary>
          <p className="mt-3 max-w-xl">
            You can change Inland’s budget. The protected surplus stays negative, and leg floors are not on this record.
          </p>
          <ExplorerNote />
          <Link href="/size/inland" className="mt-3 inline-block text-rule">
            Change the budget
          </Link>
        </details>
      </div>
    </Shell>
  );
}

function Kiln() {
  return (
    <Shell current="Market" step="board">
      <div className="max-w-3xl">
        <p className="text-sm text-muted">Comparison</p>
        <h1 className="mt-2 text-4xl font-medium tracking-tight">Kiln is held</h1>
        <p className="mt-6 font-mono text-5xl tracking-tight text-held">Held</p>
        <p className="mt-2 max-w-xl text-sm leading-6 text-muted">
          The quote is older than 5 seconds. The line keeps its last shape. The prices stay hidden, and a refresh does not fill them in.
        </p>
        <div className="mt-6">
          <HundredLine prices={kilnGhost} muted size="row" />
        </div>
        <Link href="/market/harbour" className="mt-8 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">
          Back to Harbour
        </Link>
      </div>
    </Shell>
  );
}

function Marsh() {
  return (
    <Shell current="Market" step="board">
      <div className="max-w-3xl">
        <p className="text-sm text-muted">Comparison</p>
        <h1 className="mt-2 text-4xl font-medium tracking-tight">Marsh is suspended</h1>
        <p className="mt-6 font-mono text-5xl tracking-tight">—</p>
        <p className="mt-2 max-w-xl text-sm leading-6 text-muted">
          There is no quote and no size. The mark at 100 stays so the empty line still has a reference.
        </p>
        <div className="mt-6">
          <HundredLine prices={[]} size="row" />
        </div>
        <Link href="/market/harbour" className="mt-8 inline-block rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">
          Back to Harbour
        </Link>
      </div>
    </Shell>
  );
}
