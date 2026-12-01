import type { Metadata } from "next";
import { PrototypeState } from "@/components/prototype-state";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "ParityPilot prototype",
  description: "A simulated rehearsal of a three-outcome basket. Nothing here sends a transaction.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <PrototypeState>{children}</PrototypeState>
      </body>
    </html>
  );
}
