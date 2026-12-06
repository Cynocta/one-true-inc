import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { PwaRegister } from "@/features/admin/components/PwaRegister";
import { I18nProvider } from "@/shared/providers/I18nProvider";
import { fontVars } from "../fonts";
import "../globals.css";

export const metadata: Metadata = {
  title: "Panel · One True",
  robots: { index: false, follow: false },
  // Panel instalable como app (celular): manifest, ícono de iPhone y modo pantalla completa de iOS
  manifest: "/admin/manifest.webmanifest",
  icons: { icon: "/admin/icon-192.png", apple: "/admin/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "One True", statusBarStyle: "black-translucent" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = { themeColor: "#08080a", viewportFit: "cover", width: "device-width", initialScale: 1 };

/** Layout propio del panel: sin el header/footer del sitio público, solo en español */
export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="es" className={fontVars}>
      <body style={{ background: "#0d0d0f" }}>
        <PwaRegister />
        <I18nProvider lang="es">{children}</I18nProvider>
      </body>
    </html>
  );
}
