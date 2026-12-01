import type { Metadata } from "next";
import Link from "next/link";
import { Sketch } from "@/components/sketch";
import { flows } from "@/lib/storyboard";

export const metadata: Metadata = {
  title: "Storyboards · ParityPilot prototype",
  description: "Simulated beats for the seven prototype flows.",
};

export default function StoryboardsPage() {
  return (
    <main className="mx-auto max-w-6xl px-5 py-8">
      <p className="font-mono text-[11px] text-muted">Prototype demo · simulated</p>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium tracking-tight">Storyboards</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted">
            Seven flows. A dashed arrow is movement. 0 ms means the screen waits. Reduced motion shows the finished beat.
          </p>
        </div>
        <div className="flex gap-4 text-sm">
          <Link href="/animatic" className="text-rule">
            Animatic
          </Link>
          <Link href="/motion" className="text-rule">
            Motion
          </Link>
          <Link href="/" className="text-rule">
            Scanner
          </Link>
        </div>
      </div>
      {flows.map((flow, flowIndex) => (
        <section key={flow.id} className="mt-12" aria-labelledby={flow.id}>
          <h2 id={flow.id} className="text-lg font-medium">
            {flowIndex + 1}. {flow.name}
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">{flow.intent}</p>
          <ol className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {flow.beats.map((beat, beatIndex) => (
              <li key={beat.title} className="panel rounded-2xl p-3">
                <Sketch shapes={beat.shapes} label={`${flow.name}, ${beat.title}`} />
                <p className="mt-3 font-mono text-[11px] text-muted">
                  {String(beatIndex + 1).padStart(2, "0")} · {beat.screen} · {beat.ms === 0 ? "Held" : `${beat.ms} ms`}
                </p>
                <h3 className="mt-1 text-sm font-medium">{beat.title}</h3>
                <p className="mt-2 text-sm">{beat.onScreen}</p>
                <p className="mt-2 text-sm text-muted">{beat.motion}</p>
                <p className="mt-2 text-sm text-muted">{beat.why}</p>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </main>
  );
}
