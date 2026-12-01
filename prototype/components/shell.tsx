import Link from "next/link";
import { Journey, type StepId } from "@/components/journey";
import { Logo } from "@/components/logo";
import { SessionChip } from "@/components/session-chip";
import { demoLabel } from "@/lib/demo";

export function Shell({
  current,
  step,
  children,
}: {
  current: string;
  step?: StepId | "start";
  notice?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen">
      <header>
        <div className="border-b border-line/80">
          <div className="mx-auto flex max-w-6xl items-center gap-4 px-5 py-3">
            <Link href="/" className="flex items-center gap-2.5 text-[15px] font-medium" aria-current={current === "Home" ? "page" : undefined}>
              <Logo />
              <span>ParityPilot</span>
            </Link>
            <div className="ml-auto flex items-center gap-4">
              <SessionChip />
              <Link href="/soon" className={current === "Help" ? "text-sm text-ink" : "text-sm text-muted"} aria-current={current === "Help" ? "page" : undefined}>
                Help
              </Link>
              <p className="font-mono text-[11px] text-muted">
                <span className="sm:hidden">Simulated</span>
                <span className="hidden sm:inline">{demoLabel}</span>
              </p>
            </div>
          </div>
        </div>
        {step ? <Journey step={step === "start" ? undefined : step} /> : null}
      </header>
      <main className="mx-auto max-w-6xl px-5 py-6">{children}</main>
    </div>
  );
}
