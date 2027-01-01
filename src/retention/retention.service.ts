import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DatabaseService } from '../database/database.service';

// Matches the privacy policy: analytics events 180 days, calculator reports 90 days. Sign-in data
// that has served its purpose (ended sessions, expired codes and sign-ups) goes within two days.
export const RETENTION_DAYS = { events: 180, calculator_reports: 90 } as const;

/**
 * PostgreSQL has no TTL indexes, so old rows are deleted once a day (03:30 IST).
 * Deleting is idempotent, so it is harmless if several instances run it.
 */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger('Retention');

  constructor(
    private readonly db: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Cron('0 30 3 * * *', { name: 'retention', timeZone: 'Asia/Kolkata' })
  async scheduled(): Promise<void> {
    if (!this.config.retentionJob || !this.db.configured) return;
    try {
      await this.purge();
    } catch (e) {
      this.logger.error(`retention job failed: ${(e as Error).message}`);
    }
  }

  async purge(): Promise<Record<keyof typeof RETENTION_DAYS | 'auth', number>> {
    const events = await this.db.query('delete from events where created_at < now() - make_interval(days => $1)', [RETENTION_DAYS.events]);
    const reports = await this.db.query('delete from calculator_reports where created_at < now() - make_interval(days => $1)', [
      RETENTION_DAYS.calculator_reports,
    ]);
    // Account housekeeping: ended sessions, abandoned sign-ups, used or old codes, old limit counters.
    let auth = 0;
    for (const sql of [
      "delete from sessions where expires_at < now() or last_seen_at < now() - interval '14 days'",
      'delete from admin_sessions where expires_at < now()',
      "delete from admin_log where created_at < now() - interval '1 year'",
      'delete from pending_signups where expires_at < now()',
      "delete from auth_codes where created_at < now() - interval '1 day'",
      "delete from notifications where created_at < now() - interval '90 days'",
      "delete from auth_limits where window_start < now() - interval '1 day'",
    ]) {
      auth += (await this.db.query(sql)).rowCount ?? 0;
    }
    const result = { events: events.rowCount ?? 0, calculator_reports: reports.rowCount ?? 0, auth };
    if (result.events || result.calculator_reports || result.auth) this.logger.log(`deleted old rows: ${JSON.stringify(result)}`);
    return result;
  }
}
