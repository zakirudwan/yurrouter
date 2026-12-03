import localFont from "next/font/local";
import { DOCS_CONFIG } from "@/constants/docsConfig";
import "./globals.css";

// Inter sungguhan, self-hosted (subset latin variabel 100-900, sama seperti
// yang dimuat dashboard asli via next/font/google di src/app/layout.js).
// next/font/google tidak dipakai di sini: build docs harus lolos lokal+CI
// tanpa fetch ke Google Fonts saat build.
const inter = localFont({
  src: "./fonts/InterVariable-latin.woff2",
  weight: "100 900",
  variable: "--font-inter",
  display: "swap",
});

export const metadata = {
  title: DOCS_CONFIG.title,
  description: DOCS_CONFIG.description,
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body className={`${inter.variable} bg-[#FDFAF6] text-[#5B6472]`}>
        {children}
      </body>
    </html>
  );
}
