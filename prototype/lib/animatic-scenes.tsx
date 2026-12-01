import type { ReactNode } from "react";
import { HundredLine, OutcomeMark } from "@/components/hundred-line";
import type { Scene } from "@/components/animatic-player";
import { demoLabel, inland, kilnGhost, legs, outcomes, quote } from "@/lib/demo";
import { arrive, D, draw, E, S, settle, writeIn } from "@/lib/motion";

/**
 * One scene per storyboard beat, in the same order. Markup is the end state.
 * `build` adds from-motion only. A held beat adds none.
 */

type Build = Scene["build"];
type Query = (sel: string) => Element[];

const received = ["5.450000", "0.000000", "5.350000"];

const card = "panel rounded-2xl p-4";
const action = "rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";
const quiet = "rounded-2xl border border-line px-4 py-3 text-sm text-muted";
const nav = ["Scanner", "Market", "Positions", "Review", "Help"];

function scene(render: () => ReactNode, build: Build = () => {}): Scene {
  return { render, build };
}

function pick(q: Query, sel: string) {
  return q(sel);
}

function Stage({ current, children }: { current: string; children: ReactNode }) {
  return (
    <div className="flex h-full flex-col bg-paper text-ink">
      <header className="flex items-center gap-5 border-b border-line px-5 py-3 text-sm">
        <span className="font-medium tracking-wide">ParityPilot</span>
        <nav className="flex gap-4">
          {nav.map((label) => (
            <span key={label} className={label === current ? "text-ink" : "text-muted"}>
              {label}
            </span>
          ))}
        </nav>
        <span className="ml-auto font-mono text-[11px] text-muted">{demoLabel}</span>
      </header>
      <div className="min-h-0 flex-1 overflow-hidden px-5 py-4">{children}</div>
    </div>
  );
}

function HarbourCard() {
  return (
    <article data-anim="in" className={`${card} ring-1 ring-rule`}>
      <p className="text-xs text-muted">Harbour · fresh</p>
      <p className="mt-2 font-mono text-2xl text-surplus">+{quote.protected}</p>
      <p className="text-[11px] text-muted">Protected mUSDC · optimistic +{quote.optimistic}</p>
      <div className="mt-4">
        <HundredLine prices={[34, 33, 35]} size="spark" draw />
      </div>
    </article>
  );
}

function InlandCard({ callout = false }: { callout?: boolean }) {
  return (
    <article data-anim="in" className={card}>
      <p className="text-xs text-muted">Inland · not ranked</p>
      <p className="mt-2 font-mono text-2xl text-short">{inland.protected}</p>
      <p className="text-[11px] text-muted">
        Protected mUSDC · optimistic{" "}
        <span data-anim={callout ? "status" : undefined} className="text-ink">
          {inland.optimistic}
        </span>
      </p>
      <div className="mt-4">
        <HundredLine prices={inland.prices} size="spark" draw />
      </div>
    </article>
  );
}

function KilnCard({ stamp = false, drawTrack = false }: { stamp?: boolean; drawTrack?: boolean }) {
  return (
    <article data-anim="in" className={card}>
      <p className="text-xs text-muted">Kiln</p>
      <p data-anim={stamp ? "status" : undefined} className="mt-2 font-mono text-2xl text-held">
        Held
      </p>
      <p className="text-[11px] text-muted">Figures hidden until refresh</p>
      <div className="mt-4">
        <HundredLine prices={kilnGhost} muted size="spark" draw={drawTrack} />
      </div>
    </article>
  );
}

function MarshCard({ drawTrack = false }: { drawTrack?: boolean }) {
  return (
    <article data-anim="in" className={card}>
      <p className="text-xs text-muted">Marsh</p>
      <p className="mt-2 font-mono text-2xl">—</p>
      <p className="text-[11px] text-muted">Suspended · no quote</p>
      <div className="mt-4">
        <HundredLine prices={[]} size="spark" draw={drawTrack} />
      </div>
    </article>
  );
}

function Board({ callout = false }: { callout?: boolean }) {
  return (
    <div className="mt-4 grid grid-cols-4 gap-3">
      <HarbourCard />
      <InlandCard callout={callout} />
      <KilnCard drawTrack />
      <MarshCard drawTrack />
    </div>
  );
}

const slips: Build = (tl, q, at) => {
  const cards = pick(q, "[data-anim='in']");
  if (cards.length) arrive(tl, cards, at, { duration: D.base, stagger: S.slip });
  const lines = pick(q, "[data-anim='line']");
  if (lines.length) {
    tl.from(lines, { scaleX: 0, transformOrigin: "left center", duration: D.base, ease: E("notch") }, at);
  }
};

const fadeStatus: Build = (tl, q, at) => {
  const nodes = pick(q, "[data-anim='status']");
  if (nodes.length) settle(tl, nodes, at);
};

const openMarket: Build = (tl, q, at) => {
  const rows = pick(q, "[data-anim='row']");
  if (rows.length) arrive(tl, rows, at, { duration: D.arrive, stagger: S.row });
  const side = pick(q, "[data-anim='side']");
  if (side.length) arrive(tl, side, at, { duration: D.arrive });
  const lines = pick(q, "[data-anim='line']");
  if (lines.length) {
    tl.from(lines, { scaleX: 0, transformOrigin: "left center", duration: D.arrive, ease: E("notch") }, at);
  }
};

const sizeRows: Build = (tl, q, at) => {
  const rows = pick(q, "[data-anim='row']");
  if (rows.length) writeIn(tl, rows, at);
  const total = pick(q, "[data-anim='status']");
  if (total.length) settle(tl, total, ">");
};

const sheet: Build = (tl, q, at) => {
  const nodes = pick(q, "[data-anim='in']");
  if (nodes.length) arrive(tl, nodes, at, { duration: D.quick });
};

const arriveIn: Build = (tl, q, at) => {
  const nodes = pick(q, "[data-anim='in']");
  if (nodes.length) arrive(tl, nodes, at, { duration: D.arrive, stagger: S.slip });
};

const tourOpen: Build = (tl, q, at) => {
  const lines = pick(q, "[data-anim='line']");
  if (lines.length) {
    tl.from(lines, { scaleX: 0, transformOrigin: "left center", duration: D.tour, ease: E("notch") }, at);
  }
  const names = pick(q, "[data-anim='name']");
  if (names.length) arrive(tl, names, `${at}+=0.45`, { duration: 0.4, stagger: S.row });
};

const qualityDraw: Build = (tl, q, at) => {
  const paths = pick(q, "[data-anim='draw']");
  if (paths.length) draw(tl, paths, at, S.row);
  const note = pick(q, "[data-anim='status']");
  if (note.length) settle(tl, note, ">");
};

function SizeListing({ hidden = false }: { hidden?: boolean }) {
  return (
    <section className={`${card} mx-auto w-full max-w-3xl`}>
      <p className="text-sm text-muted">mUSDC to deploy</p>
      {hidden ? (
        <p data-anim="status" className="mt-2 font-mono text-4xl text-held">
          Quote expired
        </p>
      ) : (
        <p className="mt-2 font-mono text-5xl tracking-tight">{quote.budget}</p>
      )}
      {hidden ? (
        <p className="mt-4 text-sm text-muted">Spend and surplus are withheld. Nothing here is zero.</p>
      ) : (
        <div className="mt-4">
          <div className="grid grid-cols-5 gap-2 font-mono text-[11px] text-muted">
            <span>Leg</span>
            <span className="text-right">Spend</span>
            <span className="text-right">Fee</span>
            <span className="text-right">Expected NO</span>
            <span className="text-right">Minimum NO</span>
          </div>
          {legs.map((leg) => (
            <div key={leg.name} data-anim="row" className="grid grid-cols-5 gap-2 border-t border-line py-2 font-mono text-sm">
              <span className="font-sans">{leg.name}</span>
              <span className="text-right">{leg.spend}</span>
              <span className="text-right">{leg.fee}</span>
              <span className="text-right">{leg.expected}</span>
              <span className="text-right">{leg.minimum}</span>
            </div>
          ))}
          <dl className="mt-3 space-y-2 border-t border-line pt-3 font-mono text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Spend</dt>
              <dd>{quote.budget}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Fees</dt>
              <dd>0.100000</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Protected</dt>
              <dd data-anim="status" className="text-surplus">
                +{quote.protected}
              </dd>
            </div>
          </dl>
        </div>
      )}
      {hidden ? (
        <button type="button" className={`${action} mt-5`}>
          Refresh quote
        </button>
      ) : null}
    </section>
  );
}

function LegLine({ name, state, tone }: { name: string; state: string; tone?: string }) {
  return (
    <div data-anim="row" className="flex items-baseline justify-between border-t border-line py-3">
      <span>{name}</span>
      <span className={`font-mono text-sm ${tone ?? ""}`}>{state}</span>
    </div>
  );
}

export const scenes: Record<string, Scene[]> = {
  find: [
    scene(
      () => (
        <Stage current="Scanner">
          <p className="font-mono text-[11px] uppercase tracking-wider text-rule">Scanner</p>
          <h2 className="mt-1 text-2xl font-medium">Ranked by protected surplus</h2>
          <Board />
        </Stage>
      ),
      slips,
    ),
    scene(
      () => (
        <Stage current="Scanner">
          <p className="font-mono text-[11px] uppercase tracking-wider text-rule">Scanner</p>
          <h2 className="mt-1 text-2xl font-medium">Ranked by protected surplus</h2>
          <Board callout />
          <p data-anim="status" className="mt-4 text-sm text-muted">
            Inland stays below the ranking.
          </p>
        </Stage>
      ),
      fadeStatus,
    ),
    scene(
      () => (
        <Stage current="Scanner">
          <p className="font-mono text-[11px] uppercase tracking-wider text-rule">Scanner</p>
          <h2 className="mt-1 text-2xl font-medium">Quote held</h2>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <KilnCard stamp />
            <MarshCard />
          </div>
        </Stage>
      ),
      fadeStatus,
    ),
    scene(
      () => (
        <Stage current="Market">
          <p className="font-mono text-[11px] uppercase tracking-wider text-rule">Harbour · not executable</p>
          <div className="mt-3 grid grid-cols-[1.4fr_0.7fr] gap-3">
            <article className={card}>
              <h2 className="text-2xl font-medium">Which berth is assigned?</h2>
              <p className="mt-2 text-sm text-muted">One berth is assigned. These are implied prices, not a forecast.</p>
              <div className="mt-4">
                <HundredLine prices={[34, 33, 35]} size="chart" draw />
              </div>
              <ol className="mt-4 border-t border-line">
                {outcomes.map((item) => (
                  <li key={item.name} data-anim="row" className="flex items-center gap-4 border-b border-line py-3">
                    <OutcomeMark mark={item.mark} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm">{item.name}</p>
                      <p className="font-mono text-xs text-muted">NO {item.no}%</p>
                    </div>
                    <p className="font-mono text-2xl">
                      {item.yes}
                      <span className="text-sm text-muted">% YES</span>
                    </p>
                  </li>
                ))}
              </ol>
            </article>
            <aside className="grid content-start gap-3">
              <section data-anim="side" className={card}>
                <h2 className="text-sm font-medium">Rules</h2>
                <p className="mt-3 text-sm text-muted">Exactly one berth is assigned. That YES pays. The other two NO positions pay.</p>
                <p className="mt-3 text-sm text-muted">Public trading is off.</p>
              </section>
              <section data-anim="side" className={card}>
                <h2 className="text-sm font-medium">Quote at {quote.budget}</h2>
                <p className="mt-1 font-mono text-[11px] text-muted">Fresh · 2 seconds old</p>
                <dl className="mt-4 space-y-2 font-mono text-sm">
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted">Protected</dt>
                    <dd className="text-surplus">+{quote.protected}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted">Optimistic</dt>
                    <dd>+{quote.optimistic}</dd>
                  </div>
                </dl>
              </section>
            </aside>
          </div>
        </Stage>
      ),
      openMarket,
    ),
    scene(
      () => (
        <Stage current="Scanner">
          <p className="font-mono text-[11px] uppercase tracking-wider text-rule">Size</p>
          <h2 className="mt-1 text-2xl font-medium">Harbour at {quote.budget}</h2>
          <div className="mt-4">
            <SizeListing />
          </div>
        </Stage>
      ),
      sizeRows,
    ),
    scene(
      () => (
        <Stage current="Scanner">
          <p className="font-mono text-[11px] uppercase tracking-wider text-rule">Size</p>
          <h2 className="mt-1 text-2xl font-medium">Harbour</h2>
          <div className="mt-4">
            <SizeListing hidden />
          </div>
        </Stage>
      ),
      fadeStatus,
    ),
  ],
  wallet: [
    scene(() => (
      <Stage current="Scanner">
        <p className="font-mono text-[11px] uppercase tracking-wider text-rule">Size</p>
        <h2 className="mt-1 text-2xl font-medium">A wallet is required</h2>
        <div className="mt-4">
          <SizeListing />
        </div>
        <p className="mx-auto mt-4 max-w-3xl text-sm text-muted">Nothing is signed yet. A rehearsal can be saved after a wallet is chosen.</p>
        <div className="mx-auto mt-3 max-w-3xl">
          <button type="button" className={action}>
            Use a wallet
          </button>
        </div>
      </Stage>
    )),
    scene(
      () => (
        <Stage current="Scanner">
          <section data-anim="in" className={`${card} mx-auto mt-8 w-full max-w-sm`}>
            <h2 className="text-lg font-medium">Wallet</h2>
            <p className="mt-2 text-sm text-muted">The guest key stays in this browser.</p>
            <div className="mt-4 grid gap-2">
              <button type="button" className={`${quiet} ring-1 ring-rule`}>
                Explore
              </button>
              <button type="button" className={quiet}>
                Guest key
              </button>
              <button type="button" className={quiet}>
                Phantom
              </button>
            </div>
          </section>
        </Stage>
      ),
      sheet,
    ),
    scene(
      () => (
        <Stage current="Scanner">
          <section className={`${card} mx-auto mt-8 w-full max-w-sm`}>
            <h2 className="text-lg font-medium">Wallet</h2>
            <p data-anim="status" className="mt-4 text-sm text-short">
              Phantom is missing. No address appeared.
            </p>
            <p className="mt-2 text-sm text-muted">The previous session is unchanged.</p>
            <div className="mt-4 grid gap-2">
              <button type="button" className={quiet}>
                Explore
              </button>
              <button type="button" className={quiet}>
                Guest key
              </button>
            </div>
          </section>
        </Stage>
      ),
      fadeStatus,
    ),
    scene(
      () => (
        <Stage current="Scanner">
          <section className={`${card} mx-auto mt-8 w-full max-w-md`}>
            <p data-anim="status" className="font-mono text-[11px] uppercase tracking-wider text-short">
              Network refusal
            </p>
            <h2 className="mt-2 text-lg font-medium">The cluster and the mint are both required</h2>
            <p className="mt-2 text-sm text-muted">Balance reads and the faucet do not run. Guest and Phantom are not a way around the lock.</p>
            <dl className="mt-5 space-y-2 font-mono text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-muted">SOL</dt>
                <dd>—</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted">mUSDC</dt>
                <dd>—</dd>
              </div>
            </dl>
          </section>
        </Stage>
      ),
      fadeStatus,
    ),
    scene(
      () => (
        <Stage current="Scanner">
          <div className="grid grid-cols-[0.7fr_1.1fr] gap-3">
            <section data-anim="in" className={card}>
              <h2 className="text-lg font-medium">Guest</h2>
              <p className="mt-2 text-sm text-muted">The secret stays in this browser.</p>
              <dl className="mt-4 space-y-2 font-mono text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-muted">SOL</dt>
                  <dd>0.000000</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="text-muted">mUSDC</dt>
                  <dd>0.000000</dd>
                </div>
              </dl>
            </section>
            <div data-anim="in">
              <SizeListing />
            </div>
          </div>
        </Stage>
      ),
      arriveIn,
    ),
  ],
  buy: [
    scene(
      () => (
        <Stage current="Review">
          <div data-anim="in" className="panel mx-auto w-full max-w-md rounded-[28px] px-6 py-5">
            <p className="font-mono text-[11px] text-held">Rehearsal · public trading is off</p>
            <h2 className="mt-3 text-sm text-muted">mUSDC spending ceiling</h2>
            <p className="mt-1 font-mono text-5xl tracking-tight">{quote.budget}</p>
            <div className="mt-4">
              {legs.map((leg) => (
                <div key={leg.name} data-anim="row" className="flex justify-between gap-4 border-t border-line py-2 font-mono text-sm">
                  <span className="font-sans">{leg.name}</span>
                  <span>{leg.spend}</span>
                  <span className="text-muted">{leg.minimum}</span>
                </div>
              ))}
            </div>
            <dl className="mt-2 space-y-2 border-t border-line pt-3 font-mono text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-muted">Protected surplus</dt>
                <dd className="text-surplus">+{quote.protected}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-muted">Network fee</dt>
                <dd>{quote.solThree} SOL</dd>
              </div>
            </dl>
            <label className="mt-4 flex items-start gap-3 text-sm text-muted">
              <input type="checkbox" defaultChecked className="mt-1" readOnly />
              <span>I understand a manual basket can fill one leg and leave the others unfilled.</span>
            </label>
            <button type="button" className={`${action} mt-4 w-full`}>
              Approve North only
            </button>
          </div>
        </Stage>
      ),
      (tl, q, at) => {
        const slip = pick(q, "[data-anim='in']");
        if (slip.length) arrive(tl, slip, at, { duration: D.base });
        const rows = pick(q, "[data-anim='row']");
        if (rows.length) writeIn(tl, rows, at);
      },
    ),
    scene(() => (
      <Stage current="Review">
        <div className="panel mx-auto w-full max-w-md rounded-[28px] px-6 py-5">
          <p className="font-mono text-[11px] text-held">Rehearsal · public trading is off</p>
          <h2 className="mt-3 text-sm text-muted">mUSDC spending ceiling</h2>
          <p className="mt-1 font-mono text-5xl tracking-tight">{quote.budget}</p>
          <label className="mt-5 flex items-start gap-3 text-sm text-muted">
            <input type="checkbox" className="mt-1" readOnly />
            <span>I understand a manual basket can fill one leg and leave the others unfilled.</span>
          </label>
          <button type="button" className={`${quiet} mt-4 w-full`}>
            Approve North only
          </button>
          <p className="mt-3 text-xs text-muted">The slip does not advance.</p>
        </div>
      </Stage>
    )),
    scene(
      () => (
        <Stage current="Review">
          <section className={`${card} mx-auto w-full max-w-lg`}>
            <p className="font-mono text-[11px] uppercase tracking-wider text-muted">One signature</p>
            <div data-anim="status" className="mt-3 rounded-xl px-3 py-3 ring-1 ring-rule">
              <p className="text-sm">North</p>
              <p className="font-mono text-sm">Spend {legs[0]!.spend} · minimum NO {legs[0]!.minimum}</p>
            </div>
            <LegLine name="East" state="Ready" />
            <LegLine name="West" state="Ready" />
            <p className="mt-4 text-sm text-muted">Atomic execution is unavailable.</p>
          </section>
        </Stage>
      ),
      fadeStatus,
    ),
    scene(
      () => (
        <Stage current="Review">
          <section className={`${card} mx-auto mt-6 w-full max-w-lg`}>
            <p className="text-sm">North</p>
            <p data-anim="status" className="mt-3 font-mono text-lg text-held">
              Submitted. Waiting for confirmation.
            </p>
            <p className="mt-3 text-sm text-muted">This is the signature that will be reconciled. No second transaction is created.</p>
          </section>
        </Stage>
      ),
      fadeStatus,
    ),
    scene(
      () => (
        <Stage current="Review">
          <section className={`${card} mx-auto mt-6 w-full max-w-lg`}>
            <p className="text-sm">North</p>
            <p data-anim="status" className="mt-3 font-mono text-lg text-held">
              Unknown
            </p>
            <p className="mt-3 text-sm text-muted">Review the signature. There is no retry and no unwind.</p>
          </section>
        </Stage>
      ),
      fadeStatus,
    ),
    scene(
      () => (
        <Stage current="Review">
          <section className={`${card} mx-auto w-full max-w-lg`}>
            <div className="flex items-center justify-between">
              <p>North</p>
              <p className="font-mono text-sm">Reconciled</p>
            </div>
            <p className="mt-2 text-xs text-muted">The later quote uses North’s spend {legs[0]!.spend}.</p>
            <div data-anim="in" className="mt-4 rounded-xl px-3 py-3 ring-1 ring-rule">
              <p className="text-sm">East is the next approval</p>
              <button type="button" className={`${action} mt-3`}>
                Approve East
              </button>
            </div>
            <p className="mt-4 text-sm text-muted">West stays ready.</p>
          </section>
        </Stage>
      ),
      arriveIn,
    ),
    scene(
      () => (
        <Stage current="Review">
          <section className={`${card} mx-auto mt-6 w-full max-w-lg`}>
            <p data-anim="status" className="text-sm text-muted">
              Balances cleared. The unsigned review is invalid.
            </p>
            <div className="mt-4 border-t border-line pt-4">
              <p className="text-sm">North</p>
              <p className="mt-1 font-mono text-sm text-held">Submitted · unknown</p>
              <p className="mt-2 text-xs text-muted">A signature already submitted is not cancelled.</p>
            </div>
          </section>
        </Stage>
      ),
      fadeStatus,
    ),
  ],
  recover: [
    scene(
      () => (
        <Stage current="Positions">
          <p className="font-mono text-[11px] uppercase tracking-wider text-held">Recovery</p>
          <h2 className="mt-1 text-2xl font-medium">Reconcile East</h2>
          <section className={`${card} mt-4 max-w-xl`}>
            <LegLine name="North" state="Filled" />
            <LegLine name="East" state="Unknown" tone="text-held" />
            <LegLine name="West" state="Unfilled" tone="text-muted" />
            <p className="mt-4 text-sm text-muted">Reconcile the recorded signature.</p>
          </section>
        </Stage>
      ),
      sizeRows,
    ),
    scene(() => (
      <Stage current="Positions">
        <p className="font-mono text-[11px] uppercase tracking-wider text-held">Recovery</p>
        <h2 className="mt-1 text-2xl font-medium">Stop and monitor stay</h2>
        <div className="mt-5 flex flex-wrap gap-3">
          <button type="button" className={action}>
            Stop
          </button>
          <button type="button" className={action}>
            Monitor
          </button>
          <button type="button" className={quiet}>
            Complete
          </button>
          <button type="button" className={quiet}>
            Reduce
          </button>
        </div>
        <p className="mt-4 max-w-xl text-sm text-muted">Complete and reduce are unavailable. A submitted transaction is not cancelled.</p>
      </Stage>
    )),
    scene(
      () => (
        <Stage current="Positions">
          <p className="font-mono text-[11px] uppercase tracking-wider text-rule">This basket</p>
          <h2 className="mt-1 text-2xl font-medium">One holding</h2>
          <p className="mt-1 text-sm text-muted">There is no wallet-wide total.</p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <article data-anim="in" className={card}>
              <p className="text-xs text-muted">Spent</p>
              <p className="mt-2 font-mono text-2xl">{quote.budget}</p>
              <p className="text-[11px] text-muted">mUSDC</p>
            </article>
            <article data-anim="in" className={card}>
              <p className="text-xs text-muted">Received</p>
              <p className="mt-2 text-lg">Not a full basket</p>
              <p className="text-[11px] text-muted">This basket only</p>
            </article>
          </div>
        </Stage>
      ),
      arriveIn,
    ),
    scene(
      () => (
        <Stage current="Positions">
          <p className="font-mono text-[11px] uppercase tracking-wider text-rule">This basket</p>
          <h2 className="mt-1 text-2xl font-medium">No settled receipt yet</h2>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <article className={card}>
              <p className="text-xs text-muted">Realized</p>
              <p className="mt-2 font-mono text-2xl">—</p>
              <p className="text-[11px] text-muted">Blank until a receipt exists</p>
            </article>
            <article className={card}>
              <p className="text-xs text-muted">Protected quote</p>
              <p data-anim="status" className="mt-2 font-mono text-2xl text-surplus">
                +{quote.protected}
              </p>
              <p className="text-[11px] text-muted">mUSDC · stays the quote</p>
            </article>
          </div>
        </Stage>
      ),
      fadeStatus,
    ),
  ],
  settle: [
    scene(
      () => (
        <Stage current="Positions">
          <p data-anim="status" className="font-mono text-[11px] uppercase tracking-wider text-held">
            Pending resolution
          </p>
          <h2 className="mt-1 text-2xl font-medium">Harbour</h2>
          <p className="mt-1 text-sm text-muted">Expired and unresolved. No claim is offered.</p>
          <section className={`${card} mt-4 max-w-xl`}>
            <LegLine name="North" state="Open" />
            <LegLine name="East" state="Open" />
            <LegLine name="West" state="Open" />
          </section>
        </Stage>
      ),
      fadeStatus,
    ),
    scene(
      () => (
        <Stage current="Positions">
          <p data-anim="status" className="font-mono text-[11px] uppercase tracking-wider text-rule">
            East won · finalized
          </p>
          <h2 className="mt-1 text-2xl font-medium">Claim the full balance</h2>
          <section data-anim="in" className={`${card} mt-4 max-w-xl`}>
            <p>The wallet’s full YES and NO on East, not this basket’s slice.</p>
            <p className="mt-3 text-sm text-muted">Claim sending stays unavailable in this demo.</p>
          </section>
        </Stage>
      ),
      (tl, q, at) => {
        fadeStatus(tl, q, at);
        const block = pick(q, "[data-anim='in']");
        if (block.length) arrive(tl, block, at, { duration: D.arrive });
      },
    ),
    scene(
      () => (
        <Stage current="Positions">
          <p className="font-mono text-[11px] uppercase tracking-wider text-rule">After the rehearsal · East won</p>
          <h2 className="mt-1 text-2xl font-medium">This basket</h2>
          <div className="mt-4 grid grid-cols-4 gap-3">
            <article data-anim="in" className={card}>
              <p className="text-xs text-muted">Received</p>
              <p className="mt-2 font-mono text-2xl">10.800000</p>
            </article>
            <article className={card}>
              <p className="text-xs text-muted">Realized</p>
              <p className="mt-2 font-mono text-2xl">+0.800000</p>
              <p className="text-[11px] text-muted">receipt, not the quote</p>
            </article>
            <article className={card}>
              <p className="text-xs text-muted">Protected quote</p>
              <p className="mt-2 font-mono text-2xl text-surplus">+{quote.protected}</p>
            </article>
            <article data-anim="status" className={card}>
              <p className="text-xs text-muted">FIFO</p>
              <p className="mt-2 text-lg">This basket</p>
              <p className="text-[11px] text-muted">The whole receipt</p>
            </article>
          </div>
          <section className={`${card} mt-3`}>
            <div className="grid grid-cols-3 gap-2 font-mono text-sm">
              <span>North {received[0]}</span>
              <span>East {received[1]}</span>
              <span>West {received[2]}</span>
            </div>
          </section>
        </Stage>
      ),
      (tl, q, at) => {
        const block = pick(q, "[data-anim='in']");
        if (block.length) arrive(tl, block, at, { duration: D.arrive });
        const note = pick(q, "[data-anim='status']");
        if (note.length) settle(tl, note, ">");
      },
    ),
    scene(
      () => (
        <Stage current="Positions">
          <p data-anim="status" className="font-mono text-[11px] uppercase tracking-wider text-held">
            Cancelled
          </p>
          <h2 className="mt-1 text-2xl font-medium">Cancellation floor</h2>
          <p className="mt-4 font-mono text-5xl tracking-tight">{quote.cancellation}</p>
          <p className="mt-3 text-sm text-muted">Labelled cancellation. The hundred line is not reused.</p>
        </Stage>
      ),
      fadeStatus,
    ),
    scene(
      () => (
        <Stage current="Positions">
          <p className="font-mono text-[11px] uppercase tracking-wider text-muted">Activity</p>
          <h2 className="mt-1 text-2xl font-medium">The receipt keeps its fee</h2>
          <section data-anim="in" className={`${card} mt-4 max-w-xl`}>
            <p>Trade reconciled</p>
            <p className="mt-2 font-mono text-sm">SOL fee {legs[0]!.fee}</p>
            <p className="mt-1 text-xs text-muted">Stored evidence agrees.</p>
          </section>
          <p className="mt-3 text-sm text-held">A conflicting fee is withheld. It is not averaged.</p>
        </Stage>
      ),
      arriveIn,
    ),
    scene(
      () => (
        <Stage current="Help">
          <p className="font-mono text-[11px] uppercase tracking-wider text-held">Inbox</p>
          <h2 className="mt-1 text-2xl font-medium">Critical notice</h2>
          <section data-anim="status" className={`${card} mt-4 max-w-xl`}>
            <p className="text-held">Winning tokens observed</p>
            <p className="mt-2 text-sm text-muted">Submission is unavailable.</p>
          </section>
          <p className="mt-4 text-sm text-muted">Quote expiry is not in this list. A critical notice remains after optional alerts are off.</p>
        </Stage>
      ),
      fadeStatus,
    ),
  ],
  history: [
    scene(
      () => (
        <Stage current="Positions">
          <p className="font-mono text-[11px] uppercase tracking-wider text-muted">Quality</p>
          <h2 className="mt-1 text-2xl font-medium">Drift from 100%</h2>
          <svg viewBox="0 0 240 80" className="mt-4 h-28 w-full max-w-xl" role="img" aria-label="A series that breaks at a gap">
            <path data-anim="draw" pathLength="1" strokeDasharray="1" d="M8 52 L60 30 L110 38" fill="none" stroke="var(--rule)" strokeWidth="2" />
            <path data-anim="draw" pathLength="1" strokeDasharray="1" d="M156 24 L220 32" fill="none" stroke="var(--rule)" strokeWidth="2" />
            <line x1="133" y1="12" x2="133" y2="68" stroke="var(--held)" strokeDasharray="4 4" />
          </svg>
          <p data-anim="status" className="mt-3 text-sm text-held">
            Gap · truncated
          </p>
        </Stage>
      ),
      qualityDraw,
    ),
    scene(
      () => (
        <Stage current="Positions">
          <p className="font-mono text-[11px] uppercase tracking-wider text-muted">LP</p>
          <h2 className="mt-1 text-2xl font-medium">Dock</h2>
          <section className={`${card} mt-4 max-w-xl`}>
            <p data-anim="row" className="font-mono text-4xl">
              80.000000
            </p>
            <p className="text-xs text-muted">mUSDC deposited</p>
            <p data-anim="row" className="mt-4 font-mono text-sm">
              12.5000% share
            </p>
            <p data-anim="row" className="mt-2 font-mono text-sm">
              Excess NO 20.000000
            </p>
            <div className="mt-4 space-y-1 border-t border-line pt-3 text-sm text-held">
              <p>Fees unavailable</p>
              <p>Residual value unavailable</p>
              <p>Withdrawal value unavailable</p>
            </div>
          </section>
        </Stage>
      ),
      sizeRows,
    ),
    scene(
      () => (
        <Stage current="Positions">
          <p className="font-mono text-[11px] uppercase tracking-wider text-muted">Scan</p>
          <h2 className="mt-1 text-2xl font-medium">What this page did</h2>
          <ul className="mt-4 max-w-xl space-y-2">
            <li data-anim="in" className={card}>
              Positions found
            </li>
            <li data-anim="in" className={card}>
              Accounts absent
            </li>
            <li data-anim="in" className={card}>
              Reads unavailable
            </li>
          </ul>
          <p data-anim="status" className="mt-4 text-sm text-muted">
            The next page is not this catalog.
          </p>
        </Stage>
      ),
      (tl, q, at) => {
        const items = pick(q, "[data-anim='in']");
        if (items.length) arrive(tl, items, at, { duration: D.base });
        const note = pick(q, "[data-anim='status']");
        if (note.length) settle(tl, note, ">");
      },
    ),
    scene(
      () => (
        <Stage current="Help">
          <p className="font-mono text-[11px] uppercase tracking-wider text-muted">Alerts</p>
          <h2 className="mt-1 text-2xl font-medium">Optional alerts</h2>
          <div className="mt-4 max-w-xl space-y-2">
            <p data-anim="status" className={`${card} text-muted`}>
              Cutoff off
            </p>
            <p data-anim="status" className={`${card} text-muted`}>
              Quality off
            </p>
            <p className="text-sm text-muted">The two switches save together.</p>
            <p className={`${card} text-short`}>Suspended</p>
          </div>
        </Stage>
      ),
      fadeStatus,
    ),
  ],
  tour: [
    scene(
      () => (
        <Stage current="Scanner">
          <p className="font-mono text-[11px] uppercase tracking-wider text-muted">Tour · simulated</p>
          <h2 className="mt-1 text-2xl font-medium">Harbour</h2>
          <div className="mt-4 max-w-3xl">
            <HundredLine prices={[34, 33, 35]} size="chart" draw />
          </div>
          <ul className="mt-4 flex gap-6 text-sm">
            {outcomes.map((item) => (
              <li key={item.name} data-anim="name" className="flex items-center gap-2">
                <OutcomeMark mark={item.mark} />
                <span>{item.name}</span>
                <span className="font-mono text-muted">{item.yes}%</span>
              </li>
            ))}
          </ul>
          <div className="mt-6 flex gap-3">
            <button type="button" className={quiet}>
              Skip
            </button>
            <button type="button" className={action}>
              Continue
            </button>
          </div>
        </Stage>
      ),
      tourOpen,
    ),
    scene(
      () => (
        <Stage current="Scanner">
          <p className="font-mono text-[11px] uppercase tracking-wider text-rule">Scanner</p>
          <h2 className="mt-1 text-2xl font-medium">Ranked by protected surplus</h2>
          <Board />
        </Stage>
      ),
      slips,
    ),
    scene(
      () => (
        <Stage current="Scanner">
          <p className="font-mono text-[11px] uppercase tracking-wider text-muted">Operator</p>
          <h2 className="mt-1 text-2xl font-medium">Harbour</h2>
          <p data-anim="status" className="mt-3 font-mono text-sm">
            Approved
          </p>
          <section data-anim="in" className={`${card} mt-4 max-w-xl`}>
            <p>Audit row</p>
            <p className="mt-1 font-mono text-xs text-muted">Operator · simulated time</p>
          </section>
          <p className="mt-3 text-sm text-muted">The public scanner can show it. Trading stays off.</p>
        </Stage>
      ),
      (tl, q, at) => {
        fadeStatus(tl, q, at);
        const row = pick(q, "[data-anim='in']");
        if (row.length) arrive(tl, row, ">");
      },
    ),
    scene(
      () => (
        <Stage current="Scanner">
          <p className="font-mono text-[11px] uppercase tracking-wider text-muted">Readiness</p>
          <h2 className="mt-1 text-2xl font-medium">Release gates</h2>
          <dl className={`${card} mt-4 max-w-xl space-y-3 text-sm`}>
            <div className="flex justify-between gap-4">
              <dt>Read-only health</dt>
              <dd data-anim="in">Pass</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>Trading ready</dt>
              <dd className="font-mono text-short">no</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>Claims ready</dt>
              <dd className="font-mono text-short">no</dd>
            </div>
          </dl>
        </Stage>
      ),
      arriveIn,
    ),
    scene(
      () => (
        <Stage current="Scanner">
          <p className="font-mono text-[11px] uppercase tracking-wider text-muted">Report</p>
          <h2 className="mt-1 text-2xl font-medium">Receipts by category</h2>
          <ul className="mt-4 max-w-xl space-y-2 font-mono text-sm">
            {["operator_test", "guided_demo", "independent", "unclassified"].map((name) => (
              <li key={name} data-anim="in" className={`${card} py-3`}>
                {name}
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-muted">Funding is not trading volume.</p>
          <p data-anim="status" className="mt-2 text-sm text-held">
            Coverage capped
          </p>
        </Stage>
      ),
      (tl, q, at) => {
        const rows = pick(q, "[data-anim='in']");
        if (rows.length) arrive(tl, rows, at, { duration: D.base, stagger: S.row });
        const note = pick(q, "[data-anim='status']");
        if (note.length) settle(tl, note, ">");
      },
    ),
  ],
};
