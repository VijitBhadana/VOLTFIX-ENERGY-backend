import { Body, Controller, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { clean, email, honeypot, personName, phone } from '../common/fields';
import { TEN_MINUTES } from '../common/rate-limit.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { DatabaseService } from '../database/database.service';
import { NotifyService } from '../notify/notify.service';

export const contactSchema = z.object({
  name: personName,
  phone,
  email: email.optional().or(z.literal('')),
  message: clean(1000).min(5, 'Tell us how we can help'),
  website: honeypot,
});
type ContactInput = z.output<typeof contactSchema>;

// The website has no contact form yet; this endpoint is ready for one.
@Controller('contact')
export class ContactController {
  constructor(
    private readonly db: DatabaseService,
    private readonly notify: NotifyService,
  ) {}

  // POST /api/contact → 201 { ok }
  @Post()
  @Throttle({ default: { limit: 5, ttl: TEN_MINUTES } })
  async send(@Body(new ZodValidationPipe(contactSchema)) body: ContactInput) {
    const { website, ...m } = body;
    if (website) return { ok: true };
    await this.db.query('insert into leads (name, phone, email, message) values ($1, $2, $3, $4)', [
      m.name,
      m.phone,
      m.email || null,
      m.message,
    ]);
    this.notify.lead({ kind: 'contact', name: m.name, phone: m.phone, message: m.message });
    return { ok: true };
  }
}
