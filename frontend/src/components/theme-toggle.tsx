"use client";

import { useState } from "react";
import { THEME_KEY } from "@/lib/theme";

/** Flips between light and dark and remembers the choice. Which icon shows is decided in CSS, so nothing differs between server and browser. */
export function ThemeToggle({ variant = "icon" }: { variant?: "icon" | "text" }) {
  const toggle = () => {
    const html = document.documentElement;
    const dark = html.dataset.theme === "dark" || (html.dataset.theme !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const next = dark ? "light" : "dark";
    html.dataset.theme = next;
    try { localStorage.setItem(THEME_KEY, next); } catch { /* The choice still applies to this page. */ }
  };
  return (
    <button type="button" className={variant === "icon" ? "icon-btn theme-toggle" : "theme-toggle theme-toggle-text"} aria-label="Switch between light and dark theme" onClick={toggle}>
      <svg className="theme-moon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" /></svg>
      <svg className="theme-sun" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
      {variant === "text" ? <><span className="theme-moon">Dark mode</span><span className="theme-sun">Light mode</span></> : null}
    </button>
  );
}

type ThemeSetting = "system" | "light" | "dark";

/** System, light or dark. Only rendered in a modal the user opened, so it can read the stored choice directly. */
export function ThemeChoice({ labelledBy }: { labelledBy: string }) {
  const [choice, setChoice] = useState<ThemeSetting>(() => {
    try { const stored = localStorage.getItem(THEME_KEY); return stored === "light" || stored === "dark" ? stored : "system"; }
    catch { return "system"; }
  });
  const choose = (next: ThemeSetting) => {
    setChoice(next);
    if (next === "system") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", next);
    try {
      if (next === "system") localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, next);
    } catch { /* The choice still applies to this page. */ }
  };
  return (
    <div className="segctl" role="group" aria-labelledby={labelledBy}>
      {(["system", "light", "dark"] as const).map(value => (
        <button key={value} type="button" aria-pressed={choice === value} onClick={() => choose(value)}>{value === "system" ? "System" : value === "light" ? "Light" : "Dark"}</button>
      ))}
    </div>
  );
}
