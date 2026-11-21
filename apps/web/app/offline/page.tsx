import { OfflineView } from "./offline-view";

export const dynamic = "force-static";

export const metadata = { title: "Offline · Pocketdesk" };

export default function OfflinePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-4 p-8">
      <h1 className="text-2xl font-semibold">You&apos;re offline</h1>
      <p className="text-sm text-zinc-600">
        Workspaces run on your host, so they need a connection. Your workspaces keep running (or
        stop on their idle timer) while you&apos;re away.
      </p>
      <OfflineView />
      <a href="/dashboard" className="w-fit rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white">
        Try again
      </a>
    </main>
  );
}
