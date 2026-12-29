import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PoolConfig } from 'pg';
import type { AppConfig } from '../config/config';

// node-postgres lets SSL settings inside the connection string override the `ssl` option,
// so they are removed from the URL and TLS is decided here, from DATABASE_SSL.
const SSL_PARAMS = ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert', 'sslpassword', 'uselibpqcompat'];

/** Hosts that are this machine or a docker-compose service name (no dot), where TLS is usually off. */
export function isLocalHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || !h.includes('.');
}

export function buildPoolConfig(db: AppConfig['database']): PoolConfig {
  if (!db.url) throw new Error('DATABASE_URL is not set');
  let url: URL;
  try {
    url = new URL(db.url);
  } catch {
    throw new Error('DATABASE_URL is not a valid postgres:// URL (URL-encode special characters in the password)');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('DATABASE_URL must start with postgresql:// or postgres://');
  }
  for (const p of SSL_PARAMS) url.searchParams.delete(p);

  const mode = db.ssl === 'auto' ? (isLocalHost(url.hostname) ? 'disable' : 'require') : db.ssl;
  let ssl: PoolConfig['ssl'];
  if (mode === 'disable') ssl = false;
  else if (mode === 'require') ssl = { rejectUnauthorized: false }; // encrypted; certificate not checked
  else ssl = { rejectUnauthorized: true, ...(db.caCertPath ? { ca: readFileSync(resolve(db.caCertPath), 'utf8') } : {}) };

  return {
    connectionString: url.toString(),
    ssl,
    max: db.poolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    // No query may run longer than this: a slow query under load fails fast instead of piling up.
    statement_timeout: 10_000,
    query_timeout: 12_000,
  };
}
