import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { appUrl } from "@/lib/env";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(appUrl),
  title: {
    default: "Offpage — earned distribution for AI-era publishers",
    template: "%s · Offpage",
  },
  description:
    "Offpage audits how many of your posts have no external link or mention, then earns the ones that matter podcast bookings, newsletter placements and expert quotes.",
  applicationName: "Offpage",
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafafb" },
    { media: "(prefers-color-scheme: dark)", color: "#0d0d12" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-dvh bg-background text-foreground antialiased">
        {children}
      </body>
    </html>
  );
}
