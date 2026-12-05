"use client";

import { useId, useState } from "react";

/** A term with a small, keyboard- and touch-friendly explanation toggle. */
export function TermHint({ term, children }: { term: string; children: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <span className="pp-term">
    <span>{term}</span>
    <button type="button" className="pp-term-button" aria-expanded={open} aria-controls={id} aria-label={`What does “${term}” mean?`} onClick={() => setOpen(value => !value)}>?</button>
    <span id={id} role="note" className="pp-term-note" hidden={!open}>{children}</span>
  </span>;
}
