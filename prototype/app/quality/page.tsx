import type { Metadata } from "next";
import Link from "next/link";
import { Shell } from "@/components/shell";

export const metadata: Metadata = {
  title: "Quality · ParityPilot prototype",
};

export default function QualityPage() {
  return (
    <Shell
      current="Market"
      step="harbour"
      notice="This is older Harbour history. The gap is a missing stretch, and today’s quote does not fill it. Go back to Harbour to continue the rehearsal."
    >
      <h1 className="text-4xl font-medium tracking-tight">Where the price series breaks</h1>
      <p className="mt-2 max-w-xl text-sm text-muted">
        Collected observations. The current quote does not fill a hole. Pairs that tightened or widened are counted only where identity and time held.
      </p>
      <svg viewBox="0 0 240 80" className="mt-6 h-32 w-full max-w-xl" role="img" aria-label="A series that breaks at a gap">
        <path d="M8 52 L60 30 L110 38" fill="none" stroke="var(--rule)" strokeWidth="2" />
        <path d="M156 24 L220 32" fill="none" stroke="var(--rule)" strokeWidth="2" />
        <line x1="133" y1="12" x2="133" y2="68" stroke="var(--held)" strokeDasharray="4 4" />
      </svg>
      <p className="mt-3 text-sm text-held">Gap · truncated</p>
      <dl className="mt-5 max-w-xl space-y-2 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Within 1 point</dt>
          <dd>Counted where the pair is intact</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Within 5 points</dt>
          <dd>Counted where the pair is intact</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Missing prices</dt>
          <dd>Excluded</dd>
        </div>
      </dl>
      <Link href="/market/harbour" className="mt-6 inline-block text-sm text-rule">
        Back to Harbour
      </Link>
    </Shell>
  );
}
