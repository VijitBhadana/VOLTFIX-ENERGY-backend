import { createHmac } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError } from '../common/api-error';
import { ipKey } from '../common/client-ip';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DatabaseService } from '../database/database.service';
import { Limit, LimitsService } from './limits.service';
import { hashPassword, verifyPassword } from './password';
import { parseCookies } from './sessions.service';
import { hashToken, newSessionToken } from './tokens';

/** Tries at the admin password: 5 in 15 minutes from one address, 100 an hour from everywhere. */
const TRIES_PER_IP: Limit = { kind: 'admin-ip', max: 5, windowSeconds: 15 * 60 };
const TRIES_IN_ALL: Limit = { kind: 'admin-all', max: 100, windowSeconds: 3600 };
/** An admin sign-in is short: 8 hours at most, one hour without a click. */
const MAX_HOURS = 8;
const IDLE_MINUTES = 60;

export type AdminAction = 'login' | 'login_failed' | 'logout' | 'ban' | 'unban' | 'identity_view' | 'approve' | 'reject' | 'approval_mode' | 'complaint_resolved';
export type AdminRequest = Request & { adminSession?: string | null };

/**
 * The admin signs in on the normal login form with ADMIN_EMAIL and ADMIN_PASSWORD from the
 * environment. There is no admin account in the database and no role to set, so no customer
 * account can be turned into one, and the password cannot be reset by email.
 */
@Injectable()
export class AdminAccessService {
  private readonly logger = new Logger('Admin');
  private readonly hash?: Promise<string>;
  private readonly credential?: Buffer;

  constructor(
    private readonly db: DatabaseService,
    private readonly limits: LimitsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    const { admin } = config;
    if (!admin) return;
    // Checked like any other password (scrypt), so the answer takes as long as for a normal account.
    this.hash = hashPassword(admin.password);
    this.hash.catch(() => undefined);
    this.credential = createHmac('sha256', config.auth.secret).update(`admin\n${admin.email}\n${admin.password}`).digest();
  }

  /** The address belongs to the admin: nobody can sign up with it. */
  owns(email: string): boolean {
    return this.config.admin?.email === email;
  }

  private get cookieName(): string {
    return this.config.auth.cookieSecure ? '__Host-vf_admin' : 'vf_admin';
  }

  /** Right password, or an error. Every try counts before it is checked, so parallel ones cannot slip past. */
  async checkPassword(password: string, req: Request, wrong = new ApiError(401, 'Email or password is incorrect.')): Promise<void> {
    const ip = ipKey(req.ip);
    if (!(await this.limits.take(TRIES_PER_IP, ip)) || !(await this.limits.take(TRIES_IN_ALL, 'admin'))) {
      const wait = (await this.limits.blockedFor(TRIES_PER_IP, ip)) || (await this.limits.blockedFor(TRIES_IN_ALL, 'admin')) || 60;
      throw new ApiError(429, `Too many wrong passwords. Try again in ${Math.ceil(wait / 60)} minutes.`, { retryAfter: wait }, { 'Retry-After': String(wait) });
    }
    if (!this.hash || !(await verifyPassword(password, await this.hash))) {
      await this.log('login_failed', req);
      throw wrong;
    }
    await this.limits.clear(TRIES_PER_IP, ip);
    await this.limits.clear(TRIES_IN_ALL, 'admin');
  }

  async login(password: string, req: AdminRequest, res: Response): Promise<void> {
    await this.checkPassword(password, req);
    const token = newSessionToken();
    await this.db.query(
      `insert into admin_sessions (token_hash, credential, user_agent, expires_at) values ($1, $2, $3, now() + make_interval(hours => $4))`,
      [hashToken(token), this.credential, String(req.headers['user-agent'] ?? '').slice(0, 200), MAX_HOURS],
    );
    res.cookie(this.cookieName, token, { ...this.cookieOptions(), maxAge: MAX_HOURS * 3600_000 });
    await this.log('login', req);
  }

  /** The admin session of this request, or null. */
  async resolve(req: AdminRequest): Promise<string | null> {
    if (req.adminSession !== undefined) return req.adminSession;
    const token = parseCookies(req.headers.cookie)[this.cookieName];
    if (!token || token.length > 100 || !this.credential || !this.db.configured) return (req.adminSession = null);
    // The open panel asks for notifications by itself: that is not the admin being there, so the hour runs on.
    const byItself = req.method === 'GET' && req.path === '/api/admin/notifications';
    const { rows } = await this.db.query<{ id: string }>(
      `update admin_sessions set last_seen_at = case when $4 then last_seen_at else now() end
        where token_hash = $1 and credential = $2 and expires_at > now() and last_seen_at > now() - make_interval(mins => $3) returning id`,
      [hashToken(token), this.credential, IDLE_MINUTES, byItself],
    );
    return (req.adminSession = rows[0]?.id ?? null);
  }

  /** Ends this browser's admin session, if it has one. */
  async logout(req: AdminRequest, res: Response): Promise<void> {
    if (!parseCookies(req.headers.cookie)[this.cookieName]) return;
    const id = await this.resolve(req);
    if (id) {
      await this.db.query('delete from admin_sessions where id = $1', [id]);
      await this.log('logout', req);
    }
    req.adminSession = null;
    res.clearCookie(this.cookieName, this.cookieOptions());
  }

  async log(action: AdminAction, req: Request, userId: string | null = null, detail = ''): Promise<void> {
    this.logger.log(`${action}${userId ? ` ${userId}` : ''}`);
    await this.db.query('insert into admin_log (action, user_id, detail, ip) values ($1, $2, $3, $4)', [action, userId, detail.slice(0, 500), String(req.ip ?? '').slice(0, 60)]);
  }

  // Strict: the cookie is never sent with a request that starts on another site.
  private cookieOptions() {
    return { httpOnly: true, secure: this.config.auth.cookieSecure, sameSite: 'strict' as const, path: '/' };
  }
}
