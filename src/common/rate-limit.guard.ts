import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerLimitDetail } from '@nestjs/throttler';
import type { Request } from 'express';
import { ApiError } from './api-error';
import { ipKey } from './client-ip';

/** 10 minutes, the window most write endpoints use. */
export const TEN_MINUTES = 10 * 60_000;

/**
 * Per-IP fixed-window limits (in memory, per instance). The client IP comes from `req.ip`, which
 * honours TRUST_PROXY, so requests relayed by the Next.js server are counted per visitor.
 * For several backend instances put a shared limiter (Redis / CDN / WAF) in front.
 */
@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
  protected async getTracker(req: Request): Promise<string> {
    return ipKey(req.ip);
  }

  protected async throwThrottlingException(_ctx: ExecutionContext, detail: ThrottlerLimitDetail): Promise<void> {
    const retryAfter = Math.max(1, Math.ceil(detail.timeToBlockExpire));
    throw new ApiError(
      429,
      'Too many requests. Please wait a moment and try again.',
      { retryAfter },
      { 'Retry-After': String(retryAfter) },
    );
  }
}
