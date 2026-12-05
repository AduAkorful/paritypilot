"use client";

import { useSampleMode } from "@/lib/sample-mode";

/** Says plainly that the page is showing made-up records. Renders nothing outside the development sample mode. */
export function SampleNotice({ leaveHref }: { leaveHref: string }) {
  const sample = useSampleMode();
  if (process.env.NODE_ENV !== "development" || !sample) return null;
  return (
    <div className="banner warn pf-banner" role="status">
      <b>Sample data.</b><span>These baskets are made up so you can preview this page. No wallet is connected and none of this is on Devnet.</span>
      {/* A full page load on purpose: the sample switch is read from the address, which an in-app link changes without telling this page. */}
      <a href={leaveHref} className="btn btn-ghost btn-sm">Leave the sample</a>
    </div>
  );
}
