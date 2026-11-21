import type { Metadata, Viewport } from "next";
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
      <head>
        {/* Lab-mode UI hint before anything renders (the auth cookie itself is HttpOnly). */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "if(document.cookie.split('; ').indexOf('pd-lab-ui=1')>=0)document.documentElement.dataset.lab='1'",
          }}
        />
      </head>
      <body className="min-h-screen bg-zinc-50 text-zinc-900 antialiased">{children}</body>
    </html>
  );
}
