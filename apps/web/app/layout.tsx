import type { Metadata, Viewport } from "next";
import { ServiceWorkerRegister } from "./sw-register";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pocketdesk",
  description: "Your workspace, on any computer. Leaves nothing behind.",
  applicationName: "Pocketdesk",
  appleWebApp: { capable: true, title: "Pocketdesk", statusBarStyle: "default" },
  icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = { themeColor: "#18181b", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-zinc-50 text-zinc-900 antialiased">
        {children}
        <ServiceWorkerRegister lab={false} />
      </body>
    </html>
  );
}
