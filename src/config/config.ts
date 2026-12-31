import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

export const APP_CONFIG = Symbol('APP_CONFIG');

const bool = (fallback: boolean) =>
  z
    .string()
    .trim()
    .toLowerCase()
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(v)));
const optionalText = z
  .string()
  .trim()
  .optional()
  .transform((v) => v || undefined);
const origin = (v: string) => {
  try {
    return new URL(v).origin;
  } catch {
    return null;
  }
};

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),

    // Supabase → Project → Connect → "Session pooler" URI. Leave empty only for local development.
    DATABASE_URL: optionalText,
    // auto = no TLS for localhost / docker service names, TLS for everything else (Supabase).
    DATABASE_SSL: z.enum(['auto', 'disable', 'require', 'verify']).default('auto'),
    DATABASE_CA_CERT: optionalText, // path to a PEM file (Supabase: Settings → Database → SSL certificate)
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    DB_AUTO_MIGRATE: bool(true),

    FRONTEND_URL: z.string().trim().default('http://localhost:3000'),
    CORS_ORIGINS: z.string().optional().default(''),
    ADMIN_TOKEN: optionalText,
    // The admin panel: whoever logs in on the website with these two gets it. Not set = no admin panel.
    ADMIN_EMAIL: optionalText.pipe(z.string().toLowerCase().pipe(z.email('must be an email address')).optional()),
    ADMIN_PASSWORD: optionalText.pipe(z.string().min(12, 'use at least 12 characters').max(256).optional()),
    // Shared with the website's server (same value there). Set: only that server may call this API.
    PROXY_SECRET: optionalText.pipe(z.string().min(32, 'needs 32+ random characters (openssl rand -hex 32)').optional()),
    LEAD_WEBHOOK_URL: optionalText.pipe(z.url('LEAD_WEBHOOK_URL must be a URL').optional()),
    // Which proxies may set X-Forwarded-For (Express "trust proxy" syntax). The Next.js server is one of them.
    TRUST_PROXY: z.string().trim().default('loopback, linklocal, uniquelocal'),
    RETENTION_JOB: bool(true),

    // ── Accounts ──
    // Signs session tokens and one-time codes. 32+ random characters (openssl rand -hex 32).
    // Changing it signs everybody out and voids codes already sent.
    AUTH_SECRET: optionalText,
    SESSION_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    // auto: Secure cookies when FRONTEND_URL is https://
    AUTH_COOKIE_SECURE: z.enum(['auto', 'true', 'false']).default('auto'),

    // Encrypts the Aadhaar details and photos of professionals: 64 hex characters (openssl rand -hex 32).
    // Not set: professionals cannot sign up (503). Lost or changed: what is stored can no longer be read.
    ID_ENCRYPTION_KEY: optionalText.pipe(z.string().regex(/^[0-9a-f]{64}$/i, 'must be 64 hex characters (openssl rand -hex 32)').optional()),

    // ── Email (SMTP) for sign-up codes and password resets ──
    SMTP_HOST: optionalText,
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    // auto: implicit TLS on port 465, STARTTLS (required) on any other port
    SMTP_SECURE: z.enum(['auto', 'true', 'false']).default('auto'),
    SMTP_USER: optionalText,
    SMTP_PASS: optionalText,
    MAIL_FROM: z.string().trim().default('VoltFix Energy <no-reply@voltfix.in>'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.DATABASE_URL) {
      ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'is required in production' });
    }
    if (env.NODE_ENV === 'production' && (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32)) {
      ctx.addIssue({ code: 'custom', path: ['AUTH_SECRET'], message: 'needs 32+ random characters in production (openssl rand -hex 32)' });
    }
    if (env.AUTH_SECRET && env.AUTH_SECRET.length < 32) {
      ctx.addIssue({ code: 'custom', path: ['AUTH_SECRET'], message: 'must be at least 32 characters' });
    }
    if (!env.ADMIN_EMAIL !== !env.ADMIN_PASSWORD) {
      ctx.addIssue({ code: 'custom', path: ['ADMIN_EMAIL'], message: 'set ADMIN_EMAIL and ADMIN_PASSWORD together' });
    }
    if (env.SMTP_HOST && (!env.SMTP_USER) !== (!env.SMTP_PASS)) {
      ctx.addIssue({ code: 'custom', path: ['SMTP_USER'], message: 'set SMTP_USER and SMTP_PASS together' });
    }
    if (env.DATABASE_SSL === 'verify' && env.DATABASE_CA_CERT && !existsSync(resolve(env.DATABASE_CA_CERT))) {
      ctx.addIssue({ code: 'custom', path: ['DATABASE_CA_CERT'], message: 'file not found' });
    }
  });

export interface AppConfig {
  env: 'development' | 'production' | 'test';
  port: number;
  database: {
    url?: string;
    ssl: 'auto' | 'disable' | 'require' | 'verify';
    caCertPath?: string;
    poolMax: number;
    autoMigrate: boolean;
  };
  /** The website's origin (FRONTEND_URL), used for links in emails. */
  siteUrl: string;
  /** Browser origins allowed to call the API (CSRF check + CORS). Always includes FRONTEND_URL. */
  allowedOrigins: string[];
  adminToken?: string;
  /** Email and password that open the admin panel. Not set: there is none. */
  admin?: { email: string; password: string };
  proxySecret?: string;
  leadWebhookUrl?: string;
  trustProxy: string;
  retentionJob: boolean;
  auth: {
    secret: string;
    /** true when AUTH_SECRET was not set (development): a random one is made at start. */
    secretGenerated: boolean;
    sessionDays: number;
    cookieSecure: boolean;
  };
  /** Encrypts professionals' identity details. Not set: they cannot sign up. */
  identityKey?: string;
  mail: {
    /** No host = emails are not sent (development prints them to the log instead). */
    host?: string;
    port: number;
    secure: boolean;
    user?: string;
    pass?: string;
    from: string;
  };
}

export function loadConfig(raw: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.') || 'env'}: ${i.message}`);
    throw new Error(`Invalid backend configuration:\n${lines.join('\n')}`);
  }
  const e = parsed.data;
  const allowedOrigins = [e.FRONTEND_URL, ...e.CORS_ORIGINS.split(',')]
    .map((s) => s.trim())
    .filter((s) => s && s !== '*')
    .map(origin)
    .filter((s): s is string => Boolean(s));

  return {
    env: e.NODE_ENV,
    port: e.PORT,
    database: {
      url: e.DATABASE_URL,
      ssl: e.DATABASE_SSL,
      caCertPath: e.DATABASE_CA_CERT,
      poolMax: e.DATABASE_POOL_MAX,
      autoMigrate: e.DB_AUTO_MIGRATE,
    },
    siteUrl: origin(e.FRONTEND_URL) ?? 'http://localhost:3000',
    allowedOrigins: [...new Set(allowedOrigins)],
    adminToken: e.ADMIN_TOKEN,
    admin: e.ADMIN_EMAIL && e.ADMIN_PASSWORD ? { email: e.ADMIN_EMAIL, password: e.ADMIN_PASSWORD } : undefined,
    proxySecret: e.PROXY_SECRET,
    leadWebhookUrl: e.LEAD_WEBHOOK_URL,
    trustProxy: e.TRUST_PROXY,
    retentionJob: e.RETENTION_JOB,
    auth: {
      secret: e.AUTH_SECRET ?? randomBytes(32).toString('hex'),
      secretGenerated: !e.AUTH_SECRET,
      sessionDays: e.SESSION_DAYS,
      cookieSecure: e.AUTH_COOKIE_SECURE === 'auto' ? e.FRONTEND_URL.startsWith('https://') : e.AUTH_COOKIE_SECURE === 'true',
    },
    identityKey: e.ID_ENCRYPTION_KEY,
    mail: {
      host: e.SMTP_HOST,
      port: e.SMTP_PORT,
      secure: e.SMTP_SECURE === 'auto' ? e.SMTP_PORT === 465 : e.SMTP_SECURE === 'true',
      user: e.SMTP_USER,
      pass: e.SMTP_PASS,
      from: e.MAIL_FROM,
    },
  };
}

/** Load backend/.env.local and backend/.env (real environment variables always win). */
export function loadEnvFiles(dir = process.cwd()): void {
  for (const name of ['.env.local', '.env']) {
    const file = resolve(dir, name);
    if (existsSync(file)) process.loadEnvFile(file);
  }
}
