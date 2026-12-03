import { DOCS_CONFIG } from "@/constants/docsConfig";
import "./globals.css";

export const metadata = {
  title: DOCS_CONFIG.title,
  description: DOCS_CONFIG.description,
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
      </head>
      <body className="bg-[#FDFAF6] text-[#5B6472]">
        {children}
      </body>
    </html>
  );
}
