import { trustProxyValue } from '../../src/app.setup';
import { loadConfig } from '../../src/config/config';
import { buildPoolConfig, isLocalHost } from '../../src/database/pool-config';

const SUPABASE_POOLER = 'postgresql://postgres.abcdefghijklmnop:s3cr%40t@aws-0-ap-south-1.pooler.supabase.com:5432/postgres';

describe('configuration', () => {
  test('defaults work for local development without a database', () => {
    const c = loadConfig({});
    expect(c.env).toBe('development');
    expect(c.port).toBe(4000);
    expect(c.database.url).toBeUndefined();
    expect(c.database.autoMigrate).toBe(true);
    expect(c.allowedOrigins).toEqual(['http://localhost:3000']);
  });

  test('production refuses to start without DATABASE_URL', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/DATABASE_URL: is required in production/);
  });

  test('production refuses to start without a strong AUTH_SECRET', () => {
    const prod = { NODE_ENV: 'production', DATABASE_URL: SUPABASE_POOLER };
    expect(() => loadConfig(prod)).toThrow(/AUTH_SECRET: needs 32\+ random characters/);
    expect(() => loadConfig({ ...prod, AUTH_SECRET: 'short' })).toThrow(/AUTH_SECRET/);
    const c = loadConfig({ ...prod, AUTH_SECRET: 'x'.repeat(32), FRONTEND_URL: 'https://voltfix.in' });
    expect(c.auth).toMatchObject({ secret: 'x'.repeat(32), secretGenerated: false, sessionDays: 30, cookieSecure: true });
  });

  test('development makes up an auth secret and keeps cookies usable over http://localhost', () => {
    const c = loadConfig({});
    expect(c.auth.secretGenerated).toBe(true);
    expect(c.auth.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(c.auth.cookieSecure).toBe(false);
  });

  test('the identity key is optional, but never a weak one', () => {
    expect(loadConfig({}).identityKey).toBeUndefined();
    expect(loadConfig({ ID_ENCRYPTION_KEY: 'ab'.repeat(32) }).identityKey).toBe('ab'.repeat(32));
    expect(() => loadConfig({ ID_ENCRYPTION_KEY: 'secret' })).toThrow(/ID_ENCRYPTION_KEY: must be 64 hex/);
  });

  test('SMTP: port 465 means implicit TLS; user and password go together', () => {
    expect(loadConfig({ SMTP_HOST: 'smtp.example.com', SMTP_PORT: '465' }).mail.secure).toBe(true);
    expect(loadConfig({ SMTP_HOST: 'smtp.example.com' }).mail).toMatchObject({ port: 587, secure: false });
    expect(() => loadConfig({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'me' })).toThrow(/SMTP_USER and SMTP_PASS together/);
  });

  test('allowed origins: FRONTEND_URL + CORS_ORIGINS, normalised, no wildcard', () => {
    const c = loadConfig({ FRONTEND_URL: 'https://voltfix.in/', CORS_ORIGINS: 'https://admin.voltfix.in, *, not a url, https://voltfix.in' });
    expect(c.allowedOrigins).toEqual(['https://voltfix.in', 'https://admin.voltfix.in']);
  });

  test('booleans and numbers are parsed, not taken as truthy strings', () => {
    const c = loadConfig({ DB_AUTO_MIGRATE: 'false', RETENTION_JOB: '0', PORT: '5000', DATABASE_POOL_MAX: '3' });
    expect(c.database.autoMigrate).toBe(false);
    expect(c.retentionJob).toBe(false);
    expect(c.port).toBe(5000);
    expect(c.database.poolMax).toBe(3);
  });

  test('trust proxy accepts hop counts, booleans and subnet lists', () => {
    expect(trustProxyValue('1')).toBe(1);
    expect(trustProxyValue('true')).toBe(true);
    expect(trustProxyValue('loopback, uniquelocal')).toBe('loopback, uniquelocal');
  });
});

describe('Supabase connection settings', () => {
  const db = (url: string, ssl: 'auto' | 'disable' | 'require' | 'verify' = 'auto') => ({ url, ssl, poolMax: 10, autoMigrate: true });

  test('Supabase gets TLS automatically; the password stays URL-encoded', () => {
    const p = buildPoolConfig(db(SUPABASE_POOLER));
    expect(p.ssl).toEqual({ rejectUnauthorized: false });
    expect(p.connectionString).toBe(SUPABASE_POOLER);
  });

  test('sslmode in the URL is removed so it cannot override the TLS setting', () => {
    const p = buildPoolConfig(db(`${SUPABASE_POOLER}?sslmode=require&application_name=x`));
    expect(p.connectionString).not.toContain('sslmode');
    expect(p.connectionString).toContain('application_name=x');
    expect(p.ssl).toEqual({ rejectUnauthorized: false });
  });

  test('local and docker databases default to no TLS', () => {
    expect(isLocalHost('localhost')).toBe(true);
    expect(isLocalHost('127.0.0.1')).toBe(true);
    expect(isLocalHost('db')).toBe(true);
    expect(isLocalHost('aws-0-ap-south-1.pooler.supabase.com')).toBe(false);
    expect(buildPoolConfig(db('postgres://u:p@localhost:5432/voltfix')).ssl).toBe(false);
  });

  test('explicit modes win over auto', () => {
    expect(buildPoolConfig(db(SUPABASE_POOLER, 'disable')).ssl).toBe(false);
    expect(buildPoolConfig(db(SUPABASE_POOLER, 'verify')).ssl).toEqual({ rejectUnauthorized: true });
  });

  test('clear errors for a wrong URL', () => {
    expect(() => buildPoolConfig(db('mysql://x@y/z'))).toThrow(/postgresql:\/\//);
    expect(() => buildPoolConfig(db('not a url'))).toThrow(/not a valid/);
  });
});

describe('admin and proxy settings', () => {
  test('email and password go together, the password is long, the secret is random enough', () => {
    expect(loadConfig({}).admin).toBeUndefined();
    expect(loadConfig({ ADMIN_EMAIL: 'Boss@Example.com', ADMIN_PASSWORD: 'long-enough-1' }).admin).toEqual({ email: 'boss@example.com', password: 'long-enough-1' });
    expect(() => loadConfig({ ADMIN_EMAIL: 'boss@example.com' })).toThrow(/together/);
    expect(() => loadConfig({ ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'short' })).toThrow(/12 characters/);
    expect(() => loadConfig({ PROXY_SECRET: 'short' })).toThrow(/PROXY_SECRET/);
  });
});
