import type { Metadata } from "next";
import Link from "next/link";
import { HundredLine, OutcomeMarks } from "@/components/hundred-line";
import { Shell } from "@/components/shell";
import { inland, quote } from "@/lib/demo";

export const metadata: Metadata = {
  title: "ParityPilot · a simulated basket",
  description: "How to read a three-outcome basket, then rehearse Harbour. Nothing on this site sends a transaction.",
};

const steps = [
  {
    title: "Read the board",
    body: "The scanner ranks by protected surplus. Harbour qualifies. Inland stays visible and unranked, because its protected surplus is negative.",
    href: "/scanner",
    action: "Open the scanner",
  },
  {
    title: "Size the quote",
    body: "Try 5, 10, or 25 mUSDC, or type your own amount up to 100. The scanner keeps the 10.000000 catalog figure while you do.",
    href: "/size/harbour",
    action: "Size Harbour",
  },
  {
    title: "Keep a guest key in this browser",
    body: "Explore, a guest key, and Phantom are separate. The guest key stays here. The server cannot restore it. Balances start at zero, and devnet test assets have no monetary value.",
    href: "/wallet?from=/size/harbour",
    action: "Open a wallet",
  },
  {
    title: "Approve one leg at a time",
    body: "North, then East, then West. Each approval is its own signature. Public trading is off, and atomic execution is unavailable.",
    href: "/review",
    action: "Open the rehearsal",
  },
  {
    title: "Claim the wallet’s full balance",
    body: "One claim settles the wallet’s full YES and NO on that market. It is not a slice of one basket. FIFO then attributes the receipt across baskets that share the mint.",
    href: "/soon",
    action: "Read the claim rule",
  },
];

export default function Home() {
  return (
    <Shell
      current="Home"
      step="start"
      notice="The row above is the whole rehearsal, in order. Start at the board. Harbour is the only market that qualifies."
    >
      <div className="max-w-3xl">
        <h1 className="text-4xl font-medium tracking-tight sm:text-5xl">One market. Three outcomes. One basket.</h1>
        <p className="mt-4 max-w-2xl text-base leading-7 text-muted">
          ParityPilot buys NO on every outcome. If exactly one outcome wins, the other two pay. The surplus is what remains after the most expensive leg. This site is a rehearsal of that reading. A click here does not send a transaction.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/scanner" className="rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper">
            Open the scanner
          </Link>
          <Link href="/tour" className="rounded-2xl border border-line px-4 py-3 text-sm">
            Take the tour
          </Link>
        </div>
      </div>

      <section className="mt-8 max-w-3xl">
        <HundredLine prices={[34, 33, 35]} size="chart" />
        <div className="mt-4">
          <OutcomeMarks />
        </div>
        <p className="mt-3 max-w-2xl text-sm leading-6 text-muted">
          Harbour’s YES prices are 34, 33, and 35. They sum to 102. The mark at 100 stays fixed, and the hatch is the 2 points past it. Those prices are not the basket quote.
        </p>
      </section>

      <section className="panel mt-6 max-w-3xl rounded-[28px] p-5 sm:p-6">
        <div className="grid gap-6 sm:grid-cols-2 sm:gap-0">
          <div className="sm:pr-8">
            <h2 className="text-sm text-muted">Protected surplus</h2>
            <p className="mt-2 font-mono text-4xl text-surplus">+{quote.protected}</p>
            <p className="mt-3 text-sm leading-6">
              This is the ranking. At a {quote.budget} mUSDC budget, the minimum payout still clears the spend by {quote.protected} mUSDC, which is {quote.protectedBps} bps. Green means this figure is positive.
            </p>
          </div>
          <div className="border-t border-line pt-6 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-8">
            <h2 className="text-sm text-muted">Optimistic surplus</h2>
            <p className="mt-2 font-mono text-4xl">+{quote.optimistic}</p>
            <p className="mt-3 text-sm leading-6 text-muted">
              The same basket if the expected fills arrive. It sits beside the ranking, in ink. Inland’s optimistic figure is {inland.optimistic}, and Inland still does not qualify, because its protected surplus is {inland.protected}.
            </p>
          </div>
        </div>
      </section>

      <section className="mt-10 max-w-3xl">
        <h2 className="text-lg font-medium">Go through it in this order</h2>
        <ol className="mt-3">
          {steps.map((step, index) => (
            <li key={step.title} className="grid gap-3 border-t border-line py-4 sm:grid-cols-[2rem_1fr_auto] sm:items-start">
              <span className="font-mono text-sm text-muted">{index + 1}</span>
              <div>
                <h3 className="text-sm font-medium">{step.title}</h3>
                <p className="mt-1 max-w-xl text-sm leading-6 text-muted">{step.body}</p>
              </div>
              <Link href={step.href} className="text-sm text-rule sm:pt-0.5">
                {step.action}
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <section className="panel mt-8 max-w-3xl rounded-[28px] p-5">
        <h2 className="text-lg font-medium">How color is used</h2>
        <dl className="mt-4 divide-y divide-line text-sm">
          <div className="grid gap-2 py-3 sm:grid-cols-[7rem_1fr]">
            <dt className="text-surplus">Green</dt>
            <dd>A positive protected surplus.</dd>
          </div>
          <div className="grid gap-2 py-3 sm:grid-cols-[7rem_1fr]">
            <dt className="text-short">Rose</dt>
            <dd>A negative protected surplus, or a failed leg.</dd>
          </div>
          <div className="grid gap-2 py-3 sm:grid-cols-[7rem_1fr]">
            <dt className="text-held">Amber</dt>
            <dd>A quote that is stale, cut off, unknown, or held.</dd>
          </div>
          <div className="grid gap-2 py-3 sm:grid-cols-[7rem_1fr]">
            <dt>Ink</dt>
            <dd className="text-muted">Optimistic surplus, realized surplus, and ordinary figures. A larger realized number stays ink.</dd>
          </div>
        </dl>
        <Link href="/soon" className="mt-2 inline-block text-sm text-rule">
          Help keeps this reading
        </Link>
      </section>
    </Shell>
  );
}
