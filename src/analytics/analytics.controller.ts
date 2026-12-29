import { Body, Controller, Get, Headers, HttpCode, Logger, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { TEN_MINUTES } from '../common/rate-limit.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { DatabaseService } from '../database/database.service';
import { AdminTokenGuard } from './admin-token.guard';
import { AnalyticsEvent, summarize } from './analytics-summary';
import { EventsInput, eventsSchema } from './events.schema';

const MAX_EVENTS = 100_000; // safety cap per summary request
const device = (ua = '') => (/Mobi|Android|iPhone/i.test(ua) ? 'mobile' : /iPad|Tablet/i.test(ua) ? 'tablet' : 'desktop');

@Controller()
export class AnalyticsController {
  private readonly logger = new Logger('Analytics');

  constructor(private readonly db: DatabaseService) {}

  // POST /api/events → 204. First-party, anonymous analytics: no cookies, no IP, no PII stored.
  @Post('events')
  @HttpCode(204)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async ingest(@Body(new ZodValidationPipe(eventsSchema)) body: EventsInput, @Headers('user-agent') ua?: string): Promise<void> {
    if (!this.db.configured) return;
    const dev = device(ua);
    const now = Date.now();
    const params: unknown[] = [];
    const rows = body.events.map((e) => {
      // trust the client clock only within ±1h (sendBeacon can deliver late), else use server time
      const at = new Date(e.ts && Math.abs(e.ts - now) < 3600e3 ? e.ts : now);
      params.push(e.name, e.path, e.sid, JSON.stringify(e.props), dev, at);
      const n = params.length;
      return `($${n - 5}, $${n - 4}, $${n - 3}, $${n - 2}, $${n - 1}, $${n})`;
    });
    try {
      await this.db.query(`insert into events (name, path, sid, props, device, created_at) values ${rows.join(', ')}`, params);
    } catch (e) {
      this.logger.error(`event save failed: ${(e as Error).message}`); // analytics must never surface errors to users
    }
  }

  // GET /api/analytics/summary?days=7   (Authorization: Bearer $ADMIN_TOKEN)
  @Get('analytics/summary')
  @UseGuards(AdminTokenGuard)
  @Throttle({ default: { limit: 30, ttl: TEN_MINUTES } })
  async summary(@Query('days') daysParam?: string) {
    const days = Math.min(90, Math.max(1, Number(daysParam) || 7));
    const since = new Date(Date.now() - days * 86400e3);
    const { rows } = await this.db.query<AnalyticsEvent>(
      `select name, path, sid, props, device, created_at as "createdAt"
         from events where created_at >= $1 order by created_at desc limit $2`,
      [since, MAX_EVENTS],
    );
    return { generatedAt: new Date().toISOString(), truncated: rows.length >= MAX_EVENTS, ...summarize(rows, { days }) };
  }
}
