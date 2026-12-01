import type { Metadata } from "next";
import Link from "next/link";
import { MotionBench } from "@/components/motion-bench";

export const metadata: Metadata = {
  title: "Motion · ParityPilot prototype",
  description: "Durations and eases for the simulated prototype.",
};

export default function MotionPage() {
  return (
    <main className="mx-auto max-w-6xl px-5 py-8">
      <p className="font-mono text-[11px] text-muted">Prototype demo · simulated</p>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium tracking-tight">Motion</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted">
            The beats use these durations. A held beat waits. Reduced motion shows the finished state.
          </p>
        </div>
        <div className="flex gap-4 text-sm">
          <Link href="/animatic" className="text-rule">
            Animatic
          </Link>
          <Link href="/storyboards" className="text-rule">
            Storyboards
          </Link>
          <Link href="/" className="text-rule">
            Scanner
          </Link>
        </div>
      </div>
      <MotionBench />
    </main>
  );
}
