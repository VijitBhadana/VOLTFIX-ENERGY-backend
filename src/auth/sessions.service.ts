import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError } from '../common/api-error';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DatabaseService } from '../database/database.service';
import { hashToken, newSessionToken } from './tokens';

export interface User {
  id: string;
  email: string;
  name: string;
  phone: string;
  role: 'customer' | 'pro';
  emailVerified: boolean;
  createdAt: Date;
}
export interface Auth {
  user: User;
  sessionId: string;
}
export type AuthedRequest = Request & { auth?: Auth };

/** Columns that make a `User`, for queries that join users as `u`. */
export const USER_COLUMNS = `u.id, u.email, u.name, u.phone, u.role, u.email_verified_at is not null as "emailVerified", u.created_at as "createdAt"`;

export const BANNED = 'This account has been blocked, so it cannot be used any more. If you think this is a mistake, please write to us.';

/** A session ends after this long without a visit, even before SESSION_DAYS is up. */
const IDLE_DAYS = 14;
/** Signed-in browsers kept per account; signing in on one more ends the oldest. */
const MAX_SESSIONS = 10;

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const name = part.slice(0, i).trim();
    if (!(name in out)) out[name] = part.slice(i + 1).trim();
  }
  return out;
}

/**
 * Server-side sessions. The browser gets a random token in an HttpOnly, SameSite=Lax cookie
 * (Secure and __Host- prefixed on https), the database keeps its hash. Signing out deletes the
 * row, so a session can be ended for real, and a password change ends all of them.
 */
@Injectable()
export class SessionsService {
  private readonly logger = new Logger('Sessions');

  constructor(
    private readonly db: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  get cookieName(): string {
    return this.config.auth.cookieSecure ? '__Host-vf_session' : 'vf_session';
  }

  /** Signs the browser in. Refuses banned accounts, whichever way they got here (log in, sign up, password reset). */
  async create(userId: string, req: Request, res: Response): Promise<string> {
    const token = newSessionToken();
    const { rows } = await this.db.query<{ id: string }>(
      `insert into sessions (user_id, token_hash, user_agent, expires_at)
       select $1::uuid, $2::bytea, $3::text, now() + make_interval(days => $4) where not exists (select 1 from bans where user_id = $1::uuid) returning id`,
      [userId, hashToken(token), String(req.headers['user-agent'] ?? '').slice(0, 200), this.config.auth.sessionDays],
    );
    if (!rows[0]) throw new ApiError(403, BANNED, { reason: 'banned' });
    await this.db.query(
      `delete from sessions where user_id = $1 and id not in
         (select id from sessions where user_id = $1 order by created_at desc limit $2)`,
      [userId, MAX_SESSIONS],
    );
    await this.db.query('update users set last_login_at = now() where id = $1', [userId]);
    res.cookie(this.cookieName, token, this.cookieOptions(this.config.auth.sessionDays * 86400_000));
    return rows[0].id;
  }

  /** The signed-in user for this request, or null. Never throws for a missing or stale cookie. */
  async resolve(req: AuthedRequest): Promise<Auth | null> {
    if (req.auth) return req.auth;
    const token = parseCookies(req.headers.cookie)[this.cookieName];
    if (!token || token.length > 100 || !this.db.configured) return null;
    const { rows } = await this.db.query<User & { sessionId: string; stale: boolean }>(
      `select s.id as "sessionId", s.last_seen_at < now() - interval '1 hour' as stale, ${USER_COLUMNS}
         from sessions s join users u on u.id = s.user_id
        where s.token_hash = $1 and s.expires_at > now() and s.last_seen_at > now() - make_interval(days => $2)
          and not exists (select 1 from bans b where b.user_id = u.id)`,
      [hashToken(token), IDLE_DAYS],
    );
    const row = rows[0];
    if (!row) return null;
    if (row.stale) {
      this.db.query('update sessions set last_seen_at = now() where id = $1', [row.sessionId]).catch((e: Error) => this.logger.error(e.message));
    }
    const { sessionId, stale: _stale, ...user } = row;
    req.auth = { user, sessionId };
    return req.auth;
  }

  async destroy(sessionId: string, res: Response): Promise<void> {
    await this.db.query('delete from sessions where id = $1', [sessionId]);
    this.clearCookie(res);
  }

  /** Ends every session of the account, except `keep` (the one making the request) if given. */
  async destroyAll(userId: string, keep?: string): Promise<number> {
    const r = await this.db.query('delete from sessions where user_id = $1 and id is distinct from $2', [userId, keep ?? null]);
    return r.rowCount ?? 0;
  }

  clearCookie(res: Response): void {
    res.clearCookie(this.cookieName, this.cookieOptions());
  }

  private cookieOptions(maxAge?: number) {
    return { httpOnly: true, secure: this.config.auth.cookieSecure, sameSite: 'lax' as const, path: '/', ...(maxAge ? { maxAge } : {}) };
  }
}
