import type { Metadata } from "next";
import "./globals.css";
import "./workspace-theme.css";
import { AssistantPanel } from "@weatherly/assistant-ui";
import { sitePolicy } from "./_lib/seo";
import localFont from "next/font/local";
const serif = localFont({
  src: "../public/fonts/cormorant-garamond-latin.woff2",
  weight: "400 600",
  display: "swap",
  variable: "--weatherly-serif",
});
const sans = localFont({
  src: "../public/fonts/dm-sans-latin.woff2",
  weight: "400 700",
  display: "swap",
  variable: "--weatherly-sans",
});
const montserrat = localFont({
  src: "../public/fonts/process-montserrat-latin.woff2",
  weight: "400 600",
  display: "swap",
  preload: false,
  variable: "--weatherly-montserrat",
});
export const metadata: Metadata = {
  title: { default: "Weatherly Transaction Co.", template: "%s · Weatherly" },
  description:
    "Transaction coordination for real estate agents. Ireland manages documents, deadlines and closing details through Weatherly Transaction Co.",
  metadataBase: sitePolicy().origin ? new URL(sitePolicy().origin!) : undefined,
  robots: { index: false, follow: false },
  icons: {
    icon: [
      { url: "/favicon.ico", type: "image/x-icon" },
      { url: "/favicon-16.png", sizes: "16x16", type: "image/png" },
      { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${serif.variable} ${sans.variable} ${montserrat.variable}`}
    >
      <body>
        <a className="skip-link" href="#main-content">
          Skip to content
        </a>
        {children}
        <AssistantPanel />
      </body>
    </html>
  );
}
