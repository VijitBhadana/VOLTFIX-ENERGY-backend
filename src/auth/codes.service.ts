import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DatabaseService } from '../database/database.service';
import { LimitsService, SEND_LIMIT } from './limits.service';
import { hashCode, newCode, sameBytes } from './tokens';

export type CodePurpose = 'reset_password';
export type CodeCheck = 'ok' | 'wrong' | 'expired' | 'too_many_tries';

export const CODE_MINUTES = 10;
export const CODE_MAX_TRIES = 5;
/** Wait between two codes for the same address and purpose. */
export const RESEND_SECONDS = 60;

/**
 * One-time email codes for an existing account (password reset). Only the newest code works; it
 * expires after 10 minutes and after 5 wrong tries, so guessing one (1 in a million a try) is out of reach.
 * Sign-up codes live with the pending sign-up instead (signups.service.ts).
 */
@Injectable()
export class CodesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly limits: LimitsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** A new code, or null when the address got one less than a minute ago or 5 in the last hour. */
  async issue(user: { id: string; email: string }, purpose: CodePurpose): Promise<string | null> {
    const recent = await this.db.query(
      `select 1 from auth_codes where user_id = $1 and purpose = $2 and created_at > now() - make_interval(secs => $3) limit 1`,
      [user.id, purpose, RESEND_SECONDS],
    );
    if (recent.rowCount) return null;
    if (!(await this.limits.take(SEND_LIMIT(purpose), user.email))) return null;

    const id = randomUUID();
    const code = newCode();
    await this.db.query(`update auth_codes set used_at = now() where user_id = $1 and purpose = $2 and used_at is null`, [user.id, purpose]);
    await this.db.query(
      `insert into auth_codes (id, user_id, purpose, code_hash, expires_at)
       values ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
      [id, user.id, purpose, hashCode(this.config.auth.secret, id, code), CODE_MINUTES],
    );
    return code;
  }

  /** Checks a code and, when right, uses it up. Each check counts as a try, right or wrong. */
  async check(userId: string, purpose: CodePurpose, code: string): Promise<CodeCheck> {
    const { rows } = await this.db.query<{ id: string; code_hash: Buffer }>(
      `update auth_codes set attempts = attempts + 1
        where id = (select id from auth_codes
                     where user_id = $1 and purpose = $2 and used_at is null and expires_at > now()
                     order by created_at desc limit 1)
          and attempts < $3
        returning id, code_hash`,
      [userId, purpose, CODE_MAX_TRIES],
    );
    if (!rows[0]) {
      const live = await this.db.query(
        `select 1 from auth_codes where user_id = $1 and purpose = $2 and used_at is null and expires_at > now() limit 1`,
        [userId, purpose],
      );
      return live.rowCount ? 'too_many_tries' : 'expired';
    }
    if (!sameBytes(hashCode(this.config.auth.secret, rows[0].id, code), rows[0].code_hash)) return 'wrong';
    // Two requests with the right code at once: only the first one wins.
    const used = await this.db.query(`update auth_codes set used_at = now() where id = $1 and used_at is null`, [rows[0].id]);
    return used.rowCount ? 'ok' : 'expired';
  }
}
