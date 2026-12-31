import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError } from '../common/api-error';
import { canonicalEmail } from '../common/fields';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DatabaseService } from '../database/database.service';
import { MailService } from '../mail/mail.service';
import { accountExists, verifyEmailCode } from '../mail/templates';
import { AdminAccessService } from './admin-access.service';
import type { SignupInput } from './auth.schemas';
import { CODE_MAX_TRIES, CODE_MINUTES, RESEND_SECONDS } from './codes.service';
import { aadhaarHash, seal } from './identity';
import { LimitsService, NOTICE_LIMIT, SEND_LIMIT } from './limits.service';
import { hashPassword } from './password';
import { BANNED, SessionsService, User } from './sessions.service';
import { hashCode, hashToken, newCode, newSessionToken, sameBytes } from './tokens';

/** How long a sign-up waits for its code before it has to be started again. */
const SIGNUP_MINUTES = 60;
/** "Send a new code": once a minute and 4 times an hour per sign-up, real or not. */
const RESEND_COOLDOWN = { kind: 'resend', max: 1, windowSeconds: RESEND_SECONDS };
const RESEND_HOURLY = { kind: 'resend-hour', max: 4, windowSeconds: 3600 };

/** One message for every failure, so it never tells whether the address has an account. */
export const BAD_CODE = 'That code is not right, or it has expired. Use the newest email from us, or ask for a new code.';

/**
 * Sign-up in two steps. `start` keeps the details as a pending sign-up and emails a code; `verify`
 * turns it into an account. The browser that signed up holds a random ticket, and the code only
 * works together with it. When the address already has an account, `start` answers exactly the
 * same (a ticket that leads nowhere) and emails the owner instead.
 */
@Injectable()
export class SignupsService {
  private readonly logger = new Logger('Signups');

  constructor(
    private readonly db: DatabaseService,
    private readonly limits: LimitsService,
    private readonly mail: MailService,
    private readonly sessions: SessionsService,
    private readonly admin: AdminAccessService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async start(input: Omit<SignupInput, 'website'>): Promise<{ ticket: string }> {
    const key = this.config.identityKey;
    if (input.role === 'pro' && (!key || !input.identity)) {
      throw new ApiError(503, 'Sign-up for professionals is paused for the moment. Please try again later.');
    }
    // Hash first, in every case, so the answer takes as long whether or not the address is taken.
    const passwordHash = await hashPassword(input.password);
    const ticket = newSessionToken();
    // The first email counts as a send for "Send a new code" too, for real and dead tickets alike.
    await this.limits.hit(RESEND_COOLDOWN, hashToken(ticket).toString('base64url'));
    if (!(await this.limits.take(SEND_LIMIT('signup'), input.email))) {
      throw new ApiError(429, 'We have sent several codes to this address in the last hour. Use the newest one, or try again later.', { retryAfter: 3600 }, { 'Retry-After': '3600' });
    }

    const existing = await this.db.query<{ name: string }>('select name from users where email = $1', [input.email]);
    if (existing.rows[0]) {
      if (await this.limits.take(NOTICE_LIMIT, input.email)) {
        this.mail.send(accountExists(input.email, existing.rows[0].name, this.config.siteUrl));
      }
    }

    // An address that is taken is written too, under a ticket nobody has, and removed right away:
    // storing the photo takes a moment, and a quicker answer would tell that the account exists.
    const taken = Boolean(existing.rows[0]) || this.admin.owns(input.email);
    const id = randomUUID();
    const code = newCode();
    const person = input.identity && key
      ? [aadhaarHash(key, input.identity.number), seal(key, 'details', Buffer.from(JSON.stringify({ number: input.identity.number, dob: input.identity.dob }))), seal(key, 'photo', input.identity.photo), new Date()]
      : [null, null, null, null];
    await this.db.query(
      `insert into pending_signups (id, email, name, phone, role, password_hash, ticket_hash, code_hash, expires_at, aadhaar_hash, identity_details, identity_photo, consent_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(mins => $9), $10, $11, $12, $13)`,
      [id, input.email, input.name, input.phone, input.role, passwordHash, hashToken(taken ? newSessionToken() : ticket), hashCode(this.config.auth.secret, id, code), SIGNUP_MINUTES, ...person],
    );
    if (taken) {
      this.db.query('delete from pending_signups where id = $1', [id]).catch((e: Error) => this.logger.error(`pending sign-up not removed: ${e.message}`));
      return { ticket };
    }
    this.mail.send(verifyEmailCode(input.email, input.name, code, CODE_MINUTES));
    return { ticket };
  }

  /** Emails a new code for the same sign-up. Answers the same for real and dead tickets. */
  async resend(ticket: string): Promise<void> {
    const key = hashToken(ticket).toString('base64url');
    for (const limit of [RESEND_COOLDOWN, RESEND_HOURLY]) {
      const wait = await this.limits.blockedFor(limit, key);
      if (wait) throw new ApiError(429, `Please wait ${wait} seconds before asking for another code.`, { retryAfter: wait }, { 'Retry-After': String(wait) });
    }
    await this.limits.hit(RESEND_COOLDOWN, key);
    await this.limits.hit(RESEND_HOURLY, key);

    const { rows } = await this.db.query<{ id: string; email: string; name: string }>(
      'select id, email, name from pending_signups where ticket_hash = $1 and expires_at > now()',
      [hashToken(ticket)],
    );
    const p = rows[0];
    if (!p || !(await this.limits.take(SEND_LIMIT('signup'), p.email))) return;
    const code = newCode();
    await this.db.query('update pending_signups set code_hash = $2, attempts = 0, code_sent_at = now() where id = $1', [
      p.id,
      hashCode(this.config.auth.secret, p.id, code),
    ]);
    this.mail.send(verifyEmailCode(p.email, p.name, code, CODE_MINUTES));
  }

  /** Right code + its ticket → the account exists, and this browser is signed in to it. */
  async verify(ticket: string, code: string, req: Request, res: Response): Promise<User> {
    const { rows } = await this.db.query<{ id: string; email: string; name: string; phone: string; role: string; code_hash: Buffer; identified: boolean }>(
      `update pending_signups set attempts = attempts + 1
        where ticket_hash = $1 and expires_at > now() and attempts < $2
          and code_sent_at > now() - make_interval(mins => $3)
        returning id, email, name, phone, role, code_hash, aadhaar_hash is not null as identified`,
      [hashToken(ticket), CODE_MAX_TRIES, CODE_MINUTES],
    );
    const p = rows[0];
    if (!p || !sameBytes(hashCode(this.config.auth.secret, p.id, code), p.code_hash)) {
      throw new ApiError(400, BAD_CODE, { fields: { code: BAD_CODE } });
    }

    if (p.role === 'pro' && !p.identified) throw new ApiError(400, 'Please start again and add your Aadhaar details.');

    // Banned people do not get a new account with the same mailbox, mobile or Aadhaar. Told only to someone who
    // has shown the email is theirs, like the Aadhaar answer below.
    const banned = await this.db.query(
      'select 1 from bans b, pending_signups p where p.id = $1 and (b.email = $2 or b.phone = p.phone or b.aadhaar_hash = p.aadhaar_hash) limit 1',
      [p.id, canonicalEmail(p.email)],
    );
    if (banned.rowCount) {
      await this.db.query('delete from pending_signups where id = $1', [p.id]);
      throw new ApiError(403, BANNED, { reason: 'banned' });
    }

    // One statement, so a professional's account never exists without their identity.
    let user: User | undefined;
    try {
      const created = await this.db.query<User>(
        `with p as (select * from pending_signups where id = $1),
              u as (insert into users (email, name, phone, role, password_hash)
                    select email, name, phone, role, password_hash from p
                    on conflict (email) do nothing returning *),
              i as (insert into pro_identities (user_id, aadhaar_hash, details, photo, consent_at)
                    select u.id, p.aadhaar_hash, p.identity_details, p.identity_photo, p.consent_at
                      from u join p on p.email = u.email where p.role = 'pro')
         select u.id, u.email, u.name, u.phone, u.role, true as "emailVerified", u.created_at as "createdAt" from u`,
        [p.id],
      );
      user = created.rows[0];
    } catch (e) {
      // Told only now, to someone who has shown the email is theirs, not at the first step.
      if ((e as { constraint?: string }).constraint !== 'pro_identities_aadhaar_unique') throw e;
      await this.db.query('delete from pending_signups where id = $1', [p.id]);
      throw new ApiError(409, 'This Aadhaar number is already used by another VoltFix account. Log in to that account, or write to us if it is not yours.', { reason: 'aadhaar' });
    }
    await this.db.query('delete from pending_signups where email = $1', [p.email]);
    if (!user) throw new ApiError(409, 'This email already has an account. Log in instead.');
    await this.sessions.create(user.id, req, res);
    return user;
  }
}
