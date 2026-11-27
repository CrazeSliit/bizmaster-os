import type { Metadata, Viewport } from "next";
import { ThemeProvider } from "@/components/shell/theme-provider";
import { COMPANY, PRODUCT, TAGLINE } from "@/config/brand";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: PRODUCT, template: `%s · ${PRODUCT}` },
  description: `${PRODUCT} — the internal business operating system for ${COMPANY}. ${TAGLINE}`,
  applicationName: PRODUCT,
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#000000" },
  ],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
