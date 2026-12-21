import type { Metadata } from "next";
import "./globals.css";
import { PersonaNav } from "./nav";
import { ActiveDeploymentProvider } from "@/lib/active-deployment";

export const metadata: Metadata = {
  title: "HushPay | Confidential USDC Payroll",
  description:
    "Pay your team in USDC on Stellar while keeping confidential transfer amounts private. HushPay is a testnet prototype.",
};

// Set the theme class before first paint (no flash). Dark is the canonical
// default; honor a stored choice, else fall back to the OS preference.
const themeInit = `(function(){try{var t=localStorage.getItem('theme');if(t?t==='dark':matchMedia('(prefers-color-scheme: dark)').matches){document.documentElement.classList.add('dark');}}catch(e){document.documentElement.classList.add('dark');}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen font-sans">
        <script dangerouslySetInnerHTML={{ __html: themeInit }} />
        <ActiveDeploymentProvider>
          <PersonaNav />
          {children}
        </ActiveDeploymentProvider>
      </body>
    </html>
  );
}
