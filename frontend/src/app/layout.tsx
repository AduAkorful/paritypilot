import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { AppProviders } from "@/components/providers";
// Latin subsets only, and only the weights the stylesheet uses.
import "@fontsource/instrument-serif/latin-400.css";
import "@fontsource/instrument-serif/latin-400-italic.css";
import "@fontsource/instrument-sans/latin-400.css";
import "@fontsource/instrument-sans/latin-500.css";
import "@fontsource/instrument-sans/latin-600.css";
import "@fontsource/dm-mono/latin-400.css";
import "@fontsource/dm-mono/latin-500.css";
import "./globals.css";
import { THEME_SCRIPT } from "@/lib/theme";

export const metadata: Metadata = {
  title: { default: "ParityPilot", template: "%s · ParityPilot" },
  description: "The parity layer for PREDICT's multi-outcome markets: every way into a market priced after fees, and the least you can get back shown before you buy. Solana Devnet with test USDC; nothing is sent without your approval.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f1f3f7" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0e18" },
  ],
};

// The faces every first screen draws with. Naming them here starts their download with the page itself,
// instead of after the stylesheet has been fetched and read, so text settles into its real font sooner.
const FIRST_SCREEN_FONTS = [
  new URL("@fontsource/instrument-sans/files/instrument-sans-latin-400-normal.woff2", import.meta.url),
  new URL("@fontsource/instrument-sans/files/instrument-sans-latin-600-normal.woff2", import.meta.url),
  new URL("@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2", import.meta.url),
].map(font => font.pathname);

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The script policy allows scripts by a nonce made for each request. A page built ahead of time carries no nonce,
  // so the browser would block all of its scripts; rendering every page per request gives each one its nonce.
  await connection();
  return (
    // The theme script sets data-theme before React loads, so the attribute is allowed to differ from the server's.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        {FIRST_SCREEN_FONTS.map(href => <link key={href} rel="preload" as="font" type="font/woff2" href={href} crossOrigin="anonymous" />)}
      </head>
      <body>
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}
