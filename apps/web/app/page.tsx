import Link from "next/link";
import { PRODUCT_NAME } from "@pocketdesk/core";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 p-8">
      <h1 className="text-3xl font-semibold">{PRODUCT_NAME}</h1>
      <p className="text-zinc-600">
        Your workspace on any computer. Sign in, code in the browser, log out and leave nothing
        behind.
      </p>
      <Link
        href="/login"
        className="w-fit rounded-md bg-zinc-900 px-4 py-2 text-white hover:bg-zinc-700"
      >
        Sign in
      </Link>
    </main>
  );
}
