import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { APP_CONFIG, AppConfig } from '../config/config';
import { ApiError } from './api-error';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF protection: a browser always sends Origin on cross-site POSTs. Allow it only when it is
 * the site itself (the Next.js proxy passes X-Forwarded-Host) or listed in FRONTEND_URL / CORS_ORIGINS.
 * Requests without Origin (curl, server-to-server) are not browser CSRF and pass.
 */
@Injectable()
export class OriginGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE.has(req.method)) return true;
    const origin = req.headers.origin;
    if (!origin) return true;

    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new ApiError(403, 'Origin not allowed.');
    }
    const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
    const host = forwardedHost || req.headers.host;
    if (parsed.host === host || this.config.allowedOrigins.includes(parsed.origin)) return true;
    throw new ApiError(403, 'Origin not allowed.');
  }
}
