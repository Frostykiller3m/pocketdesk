import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

/** Any Postgres-flavoured Drizzle database (postgres-js in the app, PGlite in tests). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

let cached: Db | undefined;

/** Lazy singleton: nothing connects until the first query. */
export function getDb(): Db {
  if (!cached) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    cached = drizzle(
      postgres(url, {
        max: Number(process.env.DB_POOL_MAX ?? 10),
        // DB_PREPARE=0 for transaction-pooling proxies (PgBouncer) and test servers
        prepare: process.env.DB_PREPARE !== "0",
      }),
      {
        schema,
      },
    ) as unknown as Db;
  }
  return cached;
}

export { schema };
