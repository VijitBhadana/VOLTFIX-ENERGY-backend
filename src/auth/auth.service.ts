import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError } from '../common/api-error';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DatabaseService } from '../database/database.service';
import { MailService } from '../mail/mail.service';
import { passwordChanged, resetPasswordCode } from '../mail/templates';
import { CODE_MINUTES, CodesService } from './codes.service';
import { LOGIN_FAILURES, LimitsService } from './limits.service';
import { hashPassword, needsRehash, passwordProblem, verifyPassword } from './password';
import { Auth, AuthedRequest, SessionsService, USER_COLUMNS, User } from './sessions.service';
import { BAD_CODE } from './signups.service';

const WRONG_LOGIN = 'Email or password is incorrect.';

/** Log in, log out, forgot / reset / change password. Sign-up is in signups.service.ts. */
@Injectable()
export class AuthService {
  /** Compared against when the email has no account, so a wrong email takes as long as a wrong password. */
  private readonly dummyHash: Promise<string>;

  constructor(
    private readonly db: DatabaseService,
    private readonly sessions: SessionsService,
    private readonly codes: CodesService,
    private readonly limits: LimitsService,
    private readonly mail: MailService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.dummyHash = hashPassword(randomBytes(18).toString('base64url'));
    this.dummyHash.catch(() => undefined);
  }

  /** Routes that email a code refuse early when no email can be sent (production without SMTP). */
  requireMail(): void {
    if (!this.mail.ready) throw new ApiError(503, 'We cannot send emails yet, so sign-up and password reset are paused. Please try again later.');
  }

  async login(email: string, password: string, req: AuthedRequest, res: Response): Promise<User> {
    const wait = await this.limits.blockedFor(LOGIN_FAILURES, email);
    if (wait) {
      throw new ApiError(
        429,
        `Too many wrong passwords for this email. Try again in ${Math.ceil(wait / 60)} minutes, or reset your password.`,
        { retryAfter: wait },
        { 'Retry-After': String(wait) },
      );
    }
    const { rows } = await this.db.query<User & { passwordHash: string }>(
      `select ${USER_COLUMNS}, u.password_hash as "passwordHash" from users u where u.email = $1`,
      [email],
    );
    const row = rows[0];
    const ok = await verifyPassword(password, row?.passwordHash ?? (await this.dummyHash));
    if (!row || !ok) {
      await this.limits.hit(LOGIN_FAILURES, email);
      throw new ApiError(401, WRONG_LOGIN);
    }
    await this.limits.clear(LOGIN_FAILURES, email);
    if (needsRehash(row.passwordHash)) {
      await this.db.query('update users set password_hash = $2 where id = $1', [row.id, await hashPassword(password)]);
    }
    // A fresh session every time: a session id that existed before the sign-in is never reused.
    const before = await this.sessions.resolve(req);
    if (before) await this.sessions.destroy(before.sessionId, res);
    await this.sessions.create(row.id, req, res);
    const { passwordHash: _hash, ...user } = row;
    return user;
  }

  async logout(req: AuthedRequest, res: Response): Promise<void> {
    const auth = await this.sessions.resolve(req);
    if (auth) await this.sessions.destroy(auth.sessionId, res);
    else this.sessions.clearCookie(res);
  }

  async logoutEverywhere(auth: Auth, res: Response): Promise<number> {
    const n = await this.sessions.destroyAll(auth.user.id);
    this.sessions.clearCookie(res);
    return n;
  }

  /** Always answers the same; only an existing account gets an email. */
  async forgotPassword(email: string): Promise<void> {
    const { rows } = await this.db.query<{ id: string; email: string; name: string }>('select id, email, name from users u where email = $1 and not exists (select 1 from bans where user_id = u.id)', [email]);
    const user = rows[0];
    if (!user) return;
    const code = await this.codes.issue(user, 'reset_password');
    if (code) this.mail.send(resetPasswordCode(user.email, user.name, code, CODE_MINUTES));
  }

  /** Right code → new password, every session ends, and this browser is signed in again. */
  async resetPassword(email: string, code: string, password: string, req: Request, res: Response): Promise<User> {
    const { rows } = await this.db.query<User>(`select ${USER_COLUMNS} from users u where u.email = $1`, [email]);
    const user = rows[0];
    if (!user || (await this.codes.check(user.id, 'reset_password', code)) !== 'ok') {
      throw new ApiError(400, BAD_CODE, { fields: { code: BAD_CODE } });
    }
    await this.setPassword(user, password);
    await this.sessions.destroyAll(user.id);
    await this.limits.clear(LOGIN_FAILURES, email);
    await this.sessions.create(user.id, req, res);
    return user;
  }

  /** Signed in: needs the current password. Other devices are signed out, this one stays. */
  async changePassword(auth: Auth, currentPassword: string, newPassword: string): Promise<number> {
    const { user } = auth;
    const wait = await this.limits.blockedFor(LOGIN_FAILURES, user.email);
    if (wait) throw new ApiError(429, `Too many wrong passwords. Try again in ${Math.ceil(wait / 60)} minutes.`, { retryAfter: wait }, { 'Retry-After': String(wait) });
    const { rows } = await this.db.query<{ password_hash: string }>('select password_hash from users where id = $1', [user.id]);
    if (!rows[0] || !(await verifyPassword(currentPassword, rows[0].password_hash))) {
      await this.limits.hit(LOGIN_FAILURES, user.email);
      throw new ApiError(400, 'Please check the highlighted fields and try again.', { fields: { currentPassword: 'That is not your current password' } });
    }
    const problem = passwordProblem(newPassword, user);
    if (problem) throw new ApiError(400, 'Please check the highlighted fields and try again.', { fields: { newPassword: problem } });
    await this.setPassword(user, newPassword);
    return this.sessions.destroyAll(user.id, auth.sessionId);
  }

  private async setPassword(user: User, password: string): Promise<void> {
    await this.db.query('update users set password_hash = $2, password_changed_at = now() where id = $1', [user.id, await hashPassword(password)]);
    this.mail.send(passwordChanged(user.email, user.name, this.config.siteUrl));
  }
}
