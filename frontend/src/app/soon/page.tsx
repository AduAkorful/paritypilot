import type { Metadata } from "next";
import Link from "next/link";
import { Shell } from "@/components/shell";

export const metadata: Metadata = { title: "Help" };

const path = [
  ["Home", "/", "The basket, the two surplus figures, and the order to follow."],
  ["Scanner", "/scanner", "The board ranks by protected surplus. Other markets stay visible for their own reason."],
  ["Market", "/scanner", "The question, the three outcomes, and the live quote."],
  ["Size", "/scanner", "Change the budget. The scanner keeps the catalog budget."],
  ["Wallet", "/wallet?from=/scanner", "Create a Guest wallet or connect a Solana wallet."],
  ["Rehearsal", "/review", "Acknowledge the slip, then approve the first leg. Each later leg needs its own approval."],
];

export default function HelpPage() {
  return (
    <Shell current="Help" step="start">
      <div className="max-w-3xl">
        <h1 className="text-4xl font-medium tracking-tight">How to read a basket</h1>
        <p className="mt-3 text-sm leading-6 text-muted">A basket buys NO on every outcome. If exactly one outcome wins, the other two pay. Protected surplus is what remains after the most expensive leg, and it is the only figure that ranks a market. Optimistic surplus sits beside it and does not qualify the row.</p>
      </div>
      <section className="mt-8 max-w-3xl">
        <h2 className="text-lg font-medium">Where each page fits</h2>
        <ol className="mt-3">
          {path.map(([label, href, body], index) => (
            <li key={label} className="grid gap-2 border-t border-line py-3 sm:grid-cols-[2rem_8rem_minmax(0,1fr)] sm:gap-4">
              <span className="font-mono text-sm text-muted">{index + 1}</span>
              <Link href={href} className="text-sm text-rule">{label}</Link>
              <p className="text-sm leading-6 text-muted">{body}</p>
            </li>
          ))}
        </ol>
      </section>
      <section className="mt-8 max-w-3xl">
        <h2 className="border-t border-line pt-4 text-sm font-medium">The hundred line</h2>
        <p className="mt-2 text-sm leading-6 text-muted">YES prices sit on one track. The mark at 100 stays fixed. Anything past it is hatched. A held quote ghosts the segments and hides the sum. A market without prices leaves the track empty and still shows the mark.</p>
        <h2 className="mt-6 border-t border-line pt-4 text-sm font-medium">What a claim covers</h2>
        <p className="mt-2 text-sm leading-6 text-muted">One claim settles the wallet’s full YES and NO balance on that market. It is not a slice of one basket. FIFO then attributes the receipt across baskets that share the mint. Realized surplus stays ink. The protected quote stays green.</p>
        <h2 className="mt-6 border-t border-line pt-4 text-sm font-medium">Why a control is blocked</h2>
        <p className="mt-2 text-sm leading-6 text-muted">Your market shows whether trading, recovery, and claims are available. Each leg needs its own approval. Reconcile pending transactions before resuming or reducing a partial basket. Refresh an expired quote to see current terms.</p>
      </section>
      <div className="mt-6 flex flex-wrap gap-4 text-sm">
        <Link href="/inbox" className="text-rule">Notices</Link>
        <Link href="/" className="text-rule">Back to the start</Link>
      </div>
    </Shell>
  );
}
