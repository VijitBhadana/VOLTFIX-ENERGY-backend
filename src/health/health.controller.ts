import { Controller, Get, Query, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { DatabaseService } from '../database/database.service';
import { MailService } from '../mail/mail.service';

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expire = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  try {
    return await Promise.race([work, expire]);
  } finally {
    clearTimeout(timer);
  }
}

@SkipThrottle()
@Controller()
export class HealthController {
  constructor(
    private readonly db: DatabaseService,
    private readonly mail: MailService,
  ) {}

  // GET /api/health          → liveness (cheap, no database)
  // GET /api/health?deep=1   → readiness (pings PostgreSQL); `mail` says whether account emails go out
  @Get('health')
  async health(@Query('deep') deep: string | undefined, @Res({ passthrough: true }) res: Response) {
    const base = { ok: true, service: 'VoltFix', time: new Date().toISOString() };
    if (deep !== '1') return base;
    const withMail = { ...base, mail: this.mail.mode };
    if (!this.db.configured) {
      res.status(503);
      return { ...withMail, ok: false, db: 'not-configured' };
    }
    try {
      await withTimeout(this.db.ping(), 3000);
      return { ...withMail, db: 'up' };
    } catch {
      res.status(503);
      return { ...withMail, ok: false, db: 'down' };
    }
  }

  /** Kept as an alias for older monitors. */
  @Get('status')
  status() {
    return { ok: true, service: 'VoltFix API', time: new Date().toISOString() };
  }
}
