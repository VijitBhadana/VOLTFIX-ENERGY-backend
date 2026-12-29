// npm run db:migrate: apply pending SQL migrations to DATABASE_URL and exit.
import { Pool } from 'pg';
import { loadConfig, loadEnvFiles } from '../config/config';
import { runMigrations } from './migrator';
import { buildPoolConfig } from './pool-config';

async function main(): Promise<void> {
  loadEnvFiles();
  const config = loadConfig();
  if (!config.database.url) throw new Error('DATABASE_URL is not set (add it to backend/.env)');
  const pool = new Pool(buildPoolConfig(config.database));
  try {
    const applied = await runMigrations(pool, (m) => console.log(m));
    console.log(applied.length ? `done: ${applied.length} migration(s) applied` : 'database is up to date');
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
