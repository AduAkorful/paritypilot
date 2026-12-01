import type { Metadata } from "next";
import Link from "next/link";
import { Shell } from "@/components/shell";

export const metadata: Metadata = {
  title: "Help · ParityPilot prototype",
};

const path = [
  ["Home", "/", "The basket, the two surplus figures, and the order to follow."],
  ["Scanner", "/scanner", "Harbour ranks. Inland, Kiln, and Marsh stay visible for a different reason each."],
  ["Harbour", "/market/harbour", "The question, the three outcomes, and the quote at 10.000000 mUSDC."],
  ["Size", "/size/harbour", "Change the budget. The catalog figure on the scanner stays at 10."],
  ["Wallet", "/wallet?from=/size/harbour", "Explore, a guest key, or Phantom. Only the guest key creates a session here."],
  ["Rehearsal", "/review", "Acknowledge the slip, then approve North. East and West each need their own approval."],
];

export default function HelpPage() {
  return (
    <Shell
      current="Help"
      step="start"
      notice="The row above is the rehearsal. Help is the reading you can return to from any stop."
    >
      <div className="max-w-3xl">
        <h1 className="text-4xl font-medium tracking-tight">How to read a basket</h1>
        <p className="mt-3 text-sm leading-6 text-muted">
          A basket buys NO on every outcome. If exactly one outcome wins, the other two pay. Protected surplus is what remains after the most expensive leg, and it is the only figure that ranks a market. Optimistic surplus sits beside it and does not qualify the row.
        </p>
      </div>

      <section className="mt-8 max-w-3xl">
        <h2 className="text-lg font-medium">Where each page fits</h2>
        <ol className="mt-3">
          {path.map(([label, href, body], index) => (
            <li key={label} className="grid gap-2 border-t border-line py-3 sm:grid-cols-[2rem_8rem_1fr] sm:gap-4">
              <span className="font-mono text-sm text-muted">{index + 1}</span>
              <Link href={href} className="text-sm text-rule">
                {label}
              </Link>
              <p className="text-sm leading-6 text-muted">{body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-8 max-w-3xl">
        <h2 className="border-t border-line pt-4 text-sm font-medium">The hundred line</h2>
        <p className="mt-2 text-sm leading-6 text-muted">
          YES prices sit on one track. The mark at 100 stays fixed. Anything past it is hatched. A held quote ghosts the segments and hides the sum. A suspended market leaves the track empty and still shows the mark.
        </p>
        <h2 className="mt-6 border-t border-line pt-4 text-sm font-medium">What a claim covers</h2>
        <p className="mt-2 text-sm leading-6 text-muted">
          One claim settles the wallet’s full YES and NO balance on that market. It is not a slice of one basket. FIFO then attributes the receipt across baskets that share the mint. Realized surplus stays ink. The protected quote stays green.
        </p>
        <h2 className="mt-6 border-t border-line pt-4 text-sm font-medium">Why a control is blocked</h2>
        <p className="mt-2 text-sm leading-6 text-muted">
          Public trading and public claims stay off. Atomic execution is unavailable, so each leg needs its own approval. Complete and reduce stay unavailable while a signature is unknown. A suspended market cannot be sized. An expired quote hides the spend and the surplus until you refresh it.
        </p>
      </section>

      <div className="mt-6 flex flex-wrap gap-4 text-sm">
        <Link href="/tour" className="text-rule">
          Tour
        </Link>
        <Link href="/operator" className="text-rule">
          Operator
        </Link>
        <Link href="/" className="text-rule">
          Back to the start
        </Link>
      </div>
    </Shell>
  );
}
