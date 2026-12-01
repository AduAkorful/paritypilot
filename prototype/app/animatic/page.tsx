import type { Metadata } from "next";
import Link from "next/link";
import { AnimaticView } from "@/components/animatic-view";
import { demoLabel } from "@/lib/demo";

export const metadata: Metadata = {
  title: "Animatic · ParityPilot prototype",
  description: "The seven prototype flows played at the storyboard timings.",
};

export default function AnimaticPage() {
  return (
    <main className="mx-auto max-w-6xl px-5 py-8">
      <p className="font-mono text-[11px] text-muted">{demoLabel}</p>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium tracking-tight">Animatic</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted">
            Each storyboard beat plays at its duration, then holds so the end state can be read. Half speed and reduced motion are for the rhythm.
          </p>
        </div>
        <div className="flex gap-4 text-sm">
          <Link href="/storyboards" className="text-rule">
            Storyboards
          </Link>
          <Link href="/motion" className="text-rule">
            Motion
          </Link>
          <Link href="/" className="text-rule">
            Scanner
          </Link>
        </div>
      </div>
      <div className="mt-8">
        <AnimaticView />
      </div>
    </main>
  );
}
