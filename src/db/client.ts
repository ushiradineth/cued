import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function openDb(
  path: string,
  migrations = new URL("./migrations", import.meta.url).pathname,
) {
  if (path !== ":memory:")
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const sqlite = new Database(path, { strict: true });
  sqlite.exec(
    "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
  );
  const db = drizzle(sqlite);
  migrate(db, { migrationsFolder: migrations });
  return db;
}

export type Db = ReturnType<typeof openDb>;
