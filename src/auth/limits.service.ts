import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DatabaseService } from '../database/database.service';
import { limitKey } from './tokens';

export interface Limit {
  /** e.g. 'login' or 'send:verify_email' */
  kind: string;
  max: number;
  windowSeconds: number;
}

/** Failed sign-ins per email: 10 in 15 minutes locks that email for the rest of the 15 minutes. */
export const LOGIN_FAILURES: Limit = { kind: 'login', max: 10, windowSeconds: 15 * 60 };
/** Emails we send to one address: 5 per hour each for codes, notices are rarer. */
export const SEND_LIMIT = (purpose: string): Limit => ({ kind: `send:${purpose}`, max: 5, windowSeconds: 3600 });
export const NOTICE_LIMIT: Limit = { kind: 'send:notice', max: 1, windowSeconds: 3600 };

/**
 * Fixed-window counters kept in PostgreSQL, so they hold across restarts and across several
 * backend instances, and work the same for addresses that have no account.
 */
@Injectable()
export class LimitsService {
  constructor(
    private readonly db: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private key(limit: Limit, value: string) {
    return limitKey(this.config.auth.secret, limit.kind, value);
  }

  /** Seconds until the limit opens again, or 0 if it is not reached. Does not count anything. */
  async blockedFor(limit: Limit, value: string): Promise<number> {
    const { rows } = await this.db.query<{ wait: number }>(
      `select ceil(extract(epoch from window_start + make_interval(secs => $2) - now()))::int as wait
         from auth_limits where key = $1 and hits >= $3 and window_start > now() - make_interval(secs => $2)`,
      [this.key(limit, value), limit.windowSeconds, limit.max],
    );
    return rows[0]?.wait ?? 0;
  }

  /** Counts one hit (a new window starts once the old one is over) and returns the hits in this window. */
  async hit(limit: Limit, value: string): Promise<number> {
    const { rows } = await this.db.query<{ hits: number }>(
      `insert into auth_limits as l (key, hits, window_start) values ($1, 1, now())
       on conflict (key) do update set
         hits = case when l.window_start <= now() - make_interval(secs => $2) then 1 else l.hits + 1 end,
         window_start = case when l.window_start <= now() - make_interval(secs => $2) then now() else l.window_start end
       returning hits`,
      [this.key(limit, value), limit.windowSeconds],
    );
    return rows[0].hits;
  }

  /** Counts a hit only if the limit is not reached yet; false means "limit reached, do not act". */
  async take(limit: Limit, value: string): Promise<boolean> {
    if (await this.blockedFor(limit, value)) return false;
    return (await this.hit(limit, value)) <= limit.max;
  }

  async clear(limit: Limit, value: string): Promise<void> {
    await this.db.query('delete from auth_limits where key = $1', [this.key(limit, value)]);
  }
}
