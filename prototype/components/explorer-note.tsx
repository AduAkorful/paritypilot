"use client";

import { useState } from "react";

export function ExplorerNote() {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-4 border-t border-line pt-4">
      <button type="button" className="text-sm underline underline-offset-4" onClick={() => setOpen(true)}>
        Explorer · simulated
      </button>
      {open ? <p className="mt-2 text-sm text-muted">No account is linked. This does not open a live explorer.</p> : null}
    </div>
  );
}
