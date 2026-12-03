import Link from "next/link";
import { Shell } from "@/components/shell";

const steps = [
  { title: "Explore reviewed markets", detail: "Open the scanner to see current opportunities and how much room each basket has after estimated trade costs." },
  { title: "Size a basket", detail: "Choose a budget and compare the minimum estimated payout for each possible winner. You can do this without a wallet." },
  { title: "Try it on Devnet", detail: "When a reviewed market supports trading, connect a Devnet wallet to review the transactions. Follow your holdings and any eligible claims from Positions." },
];

export function HomeView() {
  return (
    <Shell current="Home">
      <section className="grid items-center gap-10 py-10 lg:grid-cols-[1fr_1fr] lg:gap-16 lg:py-20">
        <div>
          <p className="mb-5 text-sm font-medium text-rule">Solana Devnet · test funds</p>
          <h1 className="max-w-xl text-4xl font-semibold leading-[1.08] tracking-tight sm:text-6xl">Find pricing gaps across prediction markets.</h1>
          <p className="mt-5 max-w-lg text-lg leading-8 text-muted">
            Compare the cost and potential payout of a three-outcome basket before you trade.
          </p>
          <Link href="/scanner" className="mt-7 inline-flex items-center gap-6 rounded-xl bg-rule px-5 py-3.5 font-medium text-paper hover:brightness-110">
            Explore markets <span aria-hidden="true">↗</span>
          </Link>
          <p className="mt-3 text-sm text-muted">No wallet needed to explore.</p>
        </div>
        <section className="panel rounded-3xl p-5 sm:p-7" aria-labelledby="home-payouts">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs uppercase tracking-wider text-rule">Illustrative market card</p>
            <span className="rounded-full border border-line px-2 py-1 text-xs text-muted">3 outcomes</span>
          </div>
          <h2 id="home-payouts" className="mt-3 text-xl font-medium">Which outcome wins?</h2>
          <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs" aria-label="Example outcomes">
            {["Outcome A", "Outcome B", "Outcome C"].map(label => <div key={label} className="rounded-lg border border-line bg-slip px-1 py-3">{label}</div>)}
          </div>
          <p className="mt-3 text-xs text-muted">Preview of the market layout. Live prices are in the scanner.</p>
          <dl className="mt-5 space-y-4">
            <div className="border-t border-line pt-4">
              <dt className="font-medium">YES basket</dt>
              <dd className="mt-1 text-sm leading-6 text-muted">When exactly one outcome wins, only its YES holding pays. If all three legs settle NO after cancellation, the YES basket pays zero.</dd>
            </div>
            <div className="border-t border-line pt-4">
              <dt className="font-medium">NO basket</dt>
              <dd className="mt-1 text-sm leading-6 text-muted">When exactly one outcome wins, the other two NO holdings pay. Check the reviewed rules for cancellation treatment.</dd>
            </div>
          </dl>
          <p className="mt-4 text-sm leading-6 text-muted">Buying one leg at a time can leave you exposed if you cannot finish the basket.</p>
        </section>
      </section>
      <section className="border-t border-line py-10" aria-labelledby="home-start">
        <h2 id="home-start" className="text-2xl font-medium tracking-tight">Get started</h2>
        <ol className="mt-5 grid gap-6 sm:grid-cols-3">
          {steps.map(step => <li key={step.title}>
            <h3 className="font-medium text-rule">{step.title}</h3>
            <p className="mt-2 text-sm leading-6 text-muted">{step.detail}</p>
          </li>)}
        </ol>
      </section>
    </Shell>
  );
}
