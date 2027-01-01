import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard, CurrentAuth } from '../auth/auth.guard';
import type { Auth } from '../auth/sessions.service';
import { newRef } from '../common/fields';
import { TEN_MINUTES } from '../common/rate-limit.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { complaintSchema, rateSchema, refSchema } from '../jobs/jobs.schemas';
import { BookingInput, LookupInput, bookingSchema, lookupSchema } from './bookings.schemas';
import { BookingsService } from './bookings.service';

const Ref = () => Param('ref', new ZodValidationPipe(refSchema));

@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  // POST /api/bookings: purchases the service → 201 { ok, ref, code }. Needs an account: 401 when signed out, before anything is read or stored.
  @Post()
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 5, ttl: TEN_MINUTES } })
  async create(@Body(new ZodValidationPipe(bookingSchema)) body: BookingInput, @CurrentAuth() auth: Auth) {
    const { website, ...input } = body;
    if (website) return { ok: true, ref: newRef(), code: '000000' }; // bot: pretend success, store nothing
    return { ok: true, ...(await this.bookings.create(input, auth.user)) };
  }

  // GET /api/bookings/mine → { bookings } of the signed-in account, newest first
  @Get('mine')
  @UseGuards(AuthGuard)
  async mine(@CurrentAuth() auth: Auth) {
    return { bookings: await this.bookings.forUser(auth.user.id) };
  }

  @Post(':ref/cancel')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  async cancel(@CurrentAuth() auth: Auth, @Ref() ref: string) {
    await this.bookings.cancel(auth.user, ref);
    return { ok: true };
  }

  // { stars: 1-5, comment? }, once, after the work is completed
  @Post(':ref/rate')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  async rate(@CurrentAuth() auth: Auth, @Ref() ref: string, @Body(new ZodValidationPipe(rateSchema)) body: { stars: number; comment: string }) {
    await this.bookings.rate(auth.user, ref, body.stars, body.comment);
    return { ok: true };
  }

  // { message } about the professional: goes to the admin only
  @Post(':ref/complain')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 10, ttl: TEN_MINUTES } })
  async complain(@CurrentAuth() auth: Auth, @Ref() ref: string, @Body(new ZodValidationPipe(complaintSchema)) body: { message: string }) {
    await this.bookings.complain(auth.user, ref, body.message);
    return { ok: true };
  }

  // POST /api/bookings/lookup { items: [{ ref, email }] } → { bookings }
  @Post('lookup')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: TEN_MINUTES } })
  async lookup(@Body(new ZodValidationPipe(lookupSchema)) body: LookupInput) {
    return { bookings: await this.bookings.lookup(body.items) };
  }
}
