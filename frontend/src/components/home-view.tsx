"use client";

import Link from "next/link";
import { AUTOMATIC_BASKET_LIMIT_MICRO, AUTOMATIC_WALLET_MARKET_LIMIT_MICRO, MAX_BUDGET_MICRO } from "@paritypilot/domain";
import { HomeTopMarket } from "@/components/home-top-market";
import { ParityBar, ParityLegend, Rail, outcomeClass, type ParityOutcome } from "@/components/parity-bar";
import { Shell } from "@/components/shell";
import { usdMicro } from "@/lib/money";
import { VerifiedStats } from "@/components/verified-stats";

// Illustrations for the steps. Always shown under an "Example" label; none of this is market data.
const EXAMPLE_OUTCOMES: ParityOutcome[] = [
  { name: "Outcome A", price: 0.41 },
  { name: "Outcome B", price: 0.33 },
  { name: "Outcome C", price: 0.30 },
];

const step = (index: number) => ({ "--i": index } as React.CSSProperties);

export function HomeView() {
  return (
    <Shell current="Home">
      <div className="enter">
        <section className="hero" aria-labelledby="home-title">
          <div>
            <span className="eyebrow rise">The parity layer for PREDICT&rsquo;s multi-outcome markets</span>
            <h1 id="home-title" className="rise" style={step(1)}>Know the least you can get back <em>before you buy.</em></h1>
            <p className="lede rise" style={step(2)}>On PREDICT every outcome trades in its own pool, and nothing ties the pools together. ParityPilot is the layer that does. It prices every way into a market after fees and price impact: one outcome by the cheaper of two ways, or every outcome as a basket. When the prices drift far enough from 100%, a basket pays a minimum profit whichever outcome wins. Either way you see what you pay and the least you get back before you approve anything.</p>
            <div className="cta rise" style={step(3)}>
              <Link className="btn btn-primary" href="/scanner">Browse markets <span aria-hidden="true">→</span></Link>
              <a className="btn btn-ghost" href="#how-it-works">See how it works</a>
            </div>
            <p className="fine rise" style={step(4)}>No wallet needed to look around. Runs on Solana Devnet with test USDC: test funds, not real money.</p>
          </div>
          <HomeTopMarket />
        </section>

        <section className="ha-how" id="how-it-works" aria-labelledby="how-title">
          <h2 id="how-title" className="title2">How it works</h2>
          <div className="steps">
            <article className="card step rise" style={step(1)}>
              <span className="n num">Step 1</span>
              <h3>See what a position really costs</h3>
              <p>Every market shows its prices against a fixed 100% mark; the striped part is the gap. Each outcome shows what $1.00 of payout costs after fees, and each market shows the minimum profit a basket makes at your amount, when there is one.</p>
              <div className="art">
                <span className="chip ha-tag">Example</span>
                <ParityBar outcomes={EXAMPLE_OUTCOMES} />
                <ParityLegend outcomes={EXAMPLE_OUTCOMES} />
              </div>
            </article>
            <article className="card step rise" style={step(2)}>
              <span className="n num">Step 2</span>
              <h3>Back one outcome, or all of them</h3>
              <p>One outcome can be bought two ways: YES on it, or NO on every other. The cheaper one is picked for you. A basket buys every outcome. You see what you pay and your minimum payout first, and one approval sends the buys one after another, each with its own price limit.</p>
              <div className="art">
                <span className="chip ha-tag">Example</span>
                <div className="legs3">
                  {EXAMPLE_OUTCOMES.map((outcome, index) => (
                    <div key={outcome.name} className={outcomeClass(index)}><i className="dot" />NO {outcome.name}<i>Bought</i></div>
                  ))}
                </div>
              </div>
            </article>
            <article className="card step rise" style={step(3)}>
              <span className="n num">Step 3</span>
              <h3>Sell early or collect when it settles</h3>
              <p>Portfolio follows each position from bought to result to paid. Before the result it shows what selling now returns against holding. When the result is in, you collect the payout from the position&rsquo;s page.</p>
              <div className="art">
                <span className="chip ha-tag">Example</span>
                <Rail steps={[{ label: "Bought", state: "done" }, { label: "Result", state: "done" }, { label: "Paid", note: "Collect payout", state: "now" }]} />
              </div>
            </article>
          </div>
        </section>

        <section className="ha-why" aria-labelledby="layer-title">
          <h2 id="layer-title" className="title2">What the markets leave to you</h2>
          <div className="ha-why-grid">
            <p><b>Backing an outcome has two prices.</b> Buying NO on every other outcome backs yours just as buying YES on it does. The pools price the two separately, so one is usually cheaper. ParityPilot prices both for the same amount at risk and takes the cheaper one.</p>
            <p><b>The price on screen is not what you pay.</b> Fees and the size of your own buy move it, sometimes several times over in a small pool. Every figure here is worked out from the pools themselves for your amount, as a minimum you can hold the trade to.</p>
            <p><b>A position of several buys can stop half-way.</b> If one buy does not go through, you are holding a different bet from the one you meant. The position&rsquo;s page then prices each way out exactly: finish it, sell back, or hold.</p>
          </div>
        </section>

        <section className="ha-why" aria-labelledby="why-title">
          <h2 id="why-title" className="title2">Why this runs on Solana</h2>
          <div className="ha-why-grid">
            <p><b>Small gaps are worth closing.</b> A basket is one buy per outcome now and as many payouts later. The network fees for all of them come to a fraction of a cent, so a gap of a point or two still leaves a profit.</p>
            <p><b>Prices stay current.</b> Each buy confirms in seconds, and the next one is priced after it, so the basket is built on what the market is now.</p>
            <p><b>One approval, one transaction per outcome.</b> The buys are too large to share a transaction: each uses nearly half of one transaction&rsquo;s compute limit. They are sent one after another, and if one does not go through the run stops and you choose what happens next.</p>
          </div>
        </section>

        <VerifiedStats />

        <section className="faq" aria-labelledby="faq-title">
          <div>
            <h2 id="faq-title" className="title2">Common questions</h2>
            <p className="ha-faq-lede">Everything here runs on Solana Devnet with test funds. Nothing is sent without your wallet&rsquo;s approval.</p>
          </div>
          <div className="card faq-list">
            <details>
              <summary>How is this different from trading on PREDICT directly?</summary>
              <p>PREDICT lists each outcome as its own YES/NO market. It does not check the outcomes against each other, and it has no single step that turns a position against one outcome into a position on all the others. ParityPilot works across the whole market: it compares the two ways to back an outcome, sizes and buys baskets, watches for baskets that pay with auto-pilot, and follows each position to its payout. Every trade is still an ordinary PREDICT swap signed by your own wallet.</p>
            </details>
            <details>
              <summary>Why would the prices not add up to 100%?</summary>
              <p>Each outcome trades on its own pm-AMM curve, and nothing ties the curves together. When people trade one outcome, the other prices stay where they were, so the total drifts above or below 100%. The <Link href="/parity" className="ha-link">monitor</Link> tracks that gap for every listed market.</p>
            </details>
            <details>
              <summary>What is the difference between a YES basket and a NO basket?</summary>
              <p>A basket is one buy on each of a market&rsquo;s outcomes, made together. Markets here have two to eight outcomes. Under normal resolution exactly one outcome wins.</p>
              <ul className="ha-pays">
                <li><b>YES basket.</b> You hold YES on every outcome. Only the outcome that wins pays; the others pay nothing. Its minimum payout is the smallest of the YES holdings. It is the cheaper side when the prices add up to less than 100%.</li>
                <li><b>NO basket.</b> You hold NO on every outcome. Every outcome that does not win pays. Its minimum payout is the sum of all the NO holdings except the largest. It is the cheaper side when the prices add up to more than 100%.</li>
              </ul>
            </details>
            <details>
              <summary>What do &ldquo;minimum payout&rdquo;, &ldquo;minimum profit&rdquo; and &ldquo;up to&rdquo; mean?</summary>
              <ul className="ha-pays">
                <li><b>You pay.</b> The test USDC spent across the buys. Protocol fees are included where the quote says so. SOL network fees and account rent are separate and shown before you approve.</li>
                <li><b>Minimum payout.</b> The lowest payout across the possible winners if the market resolves normally and every buy fills at its quoted minimum.</li>
                <li><b>Minimum profit.</b> Minimum payout minus what you pay. Markets are ranked by it, and a basket only qualifies when it is above zero.</li>
                <li><b>Up to.</b> What you could make if every buy fills near the expected price. It is shown for context and never ranks or qualifies a market.</li>
              </ul>
            </details>
            <details>
              <summary>Is the minimum profit guaranteed?</summary>
              <p>It holds once every buy has filled and the market resolves normally. Each buy has a price limit, and the minimum is worked out from those limits and the fees.</p>
              <p>If only one or two buys fill, the outcome you did not buy can still win. The basket&rsquo;s page then shows each choice with its exact result before you approve anything: finish the basket, sell back what you hold, or leave it. A quote that has expired hides its figures until a fresh one arrives.</p>
            </details>
            <details>
              <summary>What if the market is cancelled?</summary>
              <p>A cancelled market does not follow the normal rules. The market page says what YES and NO shares pay in that case before you buy.</p>
              <p>Where the rules resolve every outcome NO, a YES basket pays $0.00. You are asked to confirm that before buying a YES basket.</p>
              <p>A market&rsquo;s creator names its result. If the creator never does, nothing pays. Each market page shows how many results that creator has named before and how long they took.</p>
            </details>
            <details>
              <summary>Who checks the markets?</summary>
              <p>Most markets are listed automatically after onchain checks, and are marked &ldquo;Checked automatically&rdquo;. Nobody has read their rules, so a basket on one is limited to {usdMicro(AUTOMATIC_BASKET_LIMIT_MICRO)} and one wallet to {usdMicro(AUTOMATIC_WALLET_MARKET_LIMIT_MICRO)} per market. A creator with overdue results on earlier markets is not listed.</p>
              <p>Markets marked &ldquo;Reviewed&rdquo; had their rules read by a person and take baskets up to {usdMicro(MAX_BUDGET_MICRO)}.</p>
            </details>
            <details>
              <summary>What does collecting a payout cover?</summary>
              <p>One claim per outcome settles your wallet&rsquo;s full YES and NO balance on that outcome&rsquo;s market. It is not a slice of one basket. When several baskets share the same shares, the proceeds are attributed to them first in, first out, and a realised result is shown only once receipts establish it.</p>
            </details>
            <details>
              <summary>Why is a button unavailable?</summary>
              <p>Buying, selling back and collecting are each switched on per market, and the page says which one is off and why. Check the status of a pending transaction before finishing or selling a partly bought basket, and refresh an expired quote to see current terms.</p>
            </details>
            <details>
              <summary>Do I need a wallet, and is this real money?</summary>
              <p>You can browse without a wallet. To buy, create a Guest wallet in this browser. It is kept by this browser, comes back when you return, and buys every outcome of a basket with one approval. ParityPilot runs on Solana Devnet and uses test USDC, so amounts shown in dollars are test funds, not real money.</p>
            </details>
          </div>
        </section>
      </div>
    </Shell>
  );
}
