import { PRODUCT_NAME } from "@pocketdesk/core";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 p-8">
      <h1 className="text-3xl font-semibold">{PRODUCT_NAME}</h1>
      <p className="text-zinc-600">
        Your workspace on any computer. Sign in, code in the browser, log out and leave nothing
        behind.
      </p>
      <p className="text-sm text-zinc-500">M0 placeholder. Sign-in and workspaces arrive in M1.</p>
    </main>
  );
}
