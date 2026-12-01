"use client";

import Link from "next/link";
import { useLayoutEffect, useRef } from "react";
import gsap from "gsap";
import { HundredLine, OutcomeMark } from "@/components/hundred-line";
import { Shell } from "@/components/shell";
import { outcomes } from "@/lib/demo";
import { D, E, registerMotion } from "@/lib/motion";

const quiet = "rounded-2xl border border-line px-4 py-3 text-sm";
const action = "rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";

export function TourView() {
  const root = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    registerMotion();
    const ctx = gsap.context(() => {
      gsap.from("[data-anim='line']", {
        scaleX: 0,
        transformOrigin: "left center",
        duration: D.tour,
        ease: E("notch"),
      });
    }, root);
    return () => ctx.revert();
  }, []);

  return (
    <Shell
      current="Scanner"
      step="harbour"
      notice="The line draws once. Skip returns to the board. Continue opens Harbour. Neither click sends a transaction."
    >
      <section ref={root}>
        <h1 className="text-4xl font-medium tracking-tight">Harbour’s three outcomes</h1>
        <p className="mt-2 max-w-xl text-sm text-muted">North, East, and West. The mark at 100 stays fixed while the prices draw in.</p>
        <div className="mt-5 max-w-3xl">
          <HundredLine prices={[34, 33, 35]} size="chart" draw />
        </div>
        <ul className="mt-4 flex flex-wrap gap-6 text-sm">
          {outcomes.map((item) => (
            <li key={item.name} className="flex items-center gap-2">
              <OutcomeMark mark={item.mark} />
              <span>{item.name}</span>
              <span className="font-mono text-muted">{item.yes}%</span>
            </li>
          ))}
        </ul>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/scanner" className={quiet}>
            Skip
          </Link>
          <Link href="/market/harbour" className={action}>
            Continue
          </Link>
        </div>
      </section>
    </Shell>
  );
}
