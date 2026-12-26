import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import Script from "next/script";
import RegisterServiceWorker from "@/components/RegisterServiceWorker";
import ThemeProvider from "@/components/ThemeProvider";
import "./globals.css";

// Pisavi sta v projektu (src/app/fonts, iz npm paketa geist, OFL), ne z Google
// Fonts: dev strežnik brez povezave ob prevajanju je tiho vzel nadomestno pisavo
// (2026-12-19). Celoten nabor znakov, tudi š/č/ž — sicer pridejo iz nadomestne
// pisave z drugačno širino in v ChordsViewer.tsx zamaknejo akorde nad besedilom.
const geist = localFont({
  src: "./fonts/Geist-Variable.woff2",
  variable: "--font-geist",
  weight: "100 900",
  display: "swap",
});

const geistMono = localFont({
  src: "./fonts/GeistMono-Variable.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Bitne Tabs — moje skladbe za kitaro",
  description: "Osebna zbirka priljubljenih skladb za igranje na kitaro.",
  manifest: "manifest.json",
  icons: {
    icon: [
      { url: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Bitne Tabs",
  },
  // Razširitev Dark Reader naj strani ne prebarva: aplikacija ima svojo temno temo, njeni
  // atributi pa v razvoju sprožijo opozorilo o neujemanju hidracije.
  other: { "darkreader-lock": "true" },
};

export const viewport: Viewport = {
  themeColor: "#059669",
  colorScheme: "light dark",
  // Brez tega telefon v celozaslonskem načinu (ChordsViewer) pusti na mestu
  // statusne vrstice/izreza kamere prazen črn pas; odmik za izrez dodajo
  // komponente same z env(safe-area-inset-*).
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // Privzeto temno; ThemeProvider po prvem izrisu preklopi na shranjeno
    // izbiro (svetla / sistemska), če je uporabnik to izbral.
    <html
      lang="sl"
      suppressHydrationWarning
      className={`${geist.variable} ${geistMono.variable} dark h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
        <ThemeProvider />
        {children}
        <RegisterServiceWorker />
        <Script src="/install-promo.js" strategy="afterInteractive" />
        {/* gumb nazaj na ploščo Bitneverse (samo v oknu nameščene plošče) */}
        <Script src="/TomsStudios/hub-back.js" strategy="afterInteractive" />
      </body>
    </html>
  );
}
