import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';

/** backend/db/migrations, both from src/ (tests) and dist/ (built app). */
export const MIGRATIONS_DIR = join(__dirname, '..', '..', 'db', 'migrations');
const LOCK_ID = 7_401_920_261; // any constant; serialises concurrent migrators

/**
 * Applies every db/migrations/NNN_name.sql that has not run yet, in order, each in its own
 * transaction, and records it in schema_migrations. Safe to run on every start and from
 * several instances at once (advisory lock). Needs a session connection: with Supabase use the
 * session pooler (port 5432) or the direct connection, not the transaction pooler (6543).
 */
export async function runMigrations(pool: Pool, log: (msg: string) => void = () => {}, dir = MIGRATIONS_DIR): Promise<string[]> {
  const files = readdirSync(dir)
    .filter((f) => /^\d+_[\w-]+\.sql$/.test(f))
    .sort();
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('select pg_advisory_lock($1)', [LOCK_ID]);
    await client.query(`
      create table if not exists public.schema_migrations (
        version text primary key,
        applied_at timestamptz not null default now()
      );
      alter table public.schema_migrations enable row level security;
    `);
    const { rows } = await client.query<{ version: string }>('select version from public.schema_migrations');
    const done = new Set(rows.map((r) => r.version));
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = readFileSync(join(dir, file), 'utf8');
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into public.schema_migrations (version) values ($1)', [file]);
        await client.query('commit');
      } catch (e) {
        await client.query('rollback');
        throw new Error(`migration ${file} failed: ${(e as Error).message}`);
      }
      applied.push(file);
      log(`applied migration ${file}`);
    }
  } finally {
    await client.query('select pg_advisory_unlock($1)', [LOCK_ID]).catch(() => undefined);
    client.release();
  }
  return applied;
}
