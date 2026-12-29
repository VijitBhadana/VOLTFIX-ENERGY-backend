import { Body, Controller, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { AuthedRequest, SessionsService } from '../auth/sessions.service';
import { city, clean, email, honeypot, personName, phone } from '../common/fields';
import { TEN_MINUTES } from '../common/rate-limit.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { DatabaseService } from '../database/database.service';
import { NotifyService } from '../notify/notify.service';

export const electricianSchema = z.object({
  name: personName,
  phone,
  email,
  city,
  skills: clean(200).min(2, 'List at least one skill'),
  experience: z.coerce.number({ error: 'Enter years of experience' }).int().min(0).max(60),
  license: clean(60).optional().default(''),
  website: honeypot,
});
type ElectricianInput = z.output<typeof electricianSchema>;

@Controller('electricians')
export class ElectriciansController {
  constructor(
    private readonly db: DatabaseService,
    private readonly notify: NotifyService,
    private readonly sessions: SessionsService,
  ) {}

  // POST /api/electricians → 201 { ok }
  @Post()
  @Throttle({ default: { limit: 5, ttl: TEN_MINUTES } })
  async apply(@Body(new ZodValidationPipe(electricianSchema)) body: ElectricianInput, @Req() req: AuthedRequest) {
    const { website, ...a } = body;
    if (website) return { ok: true };
    const auth = await this.sessions.resolve(req);
    await this.db.query(
      `insert into electricians (name, phone, email, city, skills, experience_years, license, user_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [a.name, a.phone, a.email, a.city, a.skills, a.experience, a.license, auth?.user.id ?? null],
    );
    this.notify.lead({ kind: 'electrician', ...a });
    return { ok: true };
  }
}
