import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard, CurrentAuth } from '../auth/auth.guard';
import type { Auth } from '../auth/sessions.service';
import { newRef } from '../common/fields';
import { TEN_MINUTES } from '../common/rate-limit.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { BookingInput, LookupInput, bookingSchema, lookupSchema } from './bookings.schemas';
import { BookingsService } from './bookings.service';

@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  // POST /api/bookings → 201 { ok, ref }. Needs an account: 401 when signed out, before anything is read or stored.
  @Post()
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 5, ttl: TEN_MINUTES } })
  async create(@Body(new ZodValidationPipe(bookingSchema)) body: BookingInput, @CurrentAuth() auth: Auth) {
    const { website, ...input } = body;
    if (website) return { ok: true, ref: newRef() }; // bot: pretend success, store nothing
    return { ok: true, ref: await this.bookings.create(input, auth.user.id) };
  }

  // GET /api/bookings/mine → { bookings } of the signed-in account, newest first
  @Get('mine')
  @UseGuards(AuthGuard)
  async mine(@CurrentAuth() auth: Auth) {
    return { bookings: await this.bookings.forUser(auth.user.id) };
  }

  // POST /api/bookings/lookup { items: [{ ref, email }] } → { bookings }
  @Post('lookup')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: TEN_MINUTES } })
  async lookup(@Body(new ZodValidationPipe(lookupSchema)) body: LookupInput) {
    return { bookings: await this.bookings.lookup(body.items) };
  }
}
