import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError } from './api-error';

const GENERIC: Record<number, string> = {
  400: 'Invalid request.',
  401: 'Unauthorised.',
  403: 'Forbidden.',
  404: 'Not found',
  405: 'Method not allowed.',
  413: 'Request is too large.',
  415: 'Send the request body as JSON.',
};

/**
 * Every error leaves the API as `{ error: "..." }`. Internal details are logged,
 * never returned to the client.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HTTP');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    if (res.headersSent) return;
    res.setHeader('Cache-Control', 'no-store');

    if (exception instanceof ApiError) {
      for (const [k, v] of Object.entries(exception.headers)) res.setHeader(k, v);
      res.status(exception.getStatus()).json(exception.getResponse());
      return;
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      res.status(status).json({ error: GENERIC[status] ?? 'Request failed.' });
      return;
    }
    // Errors thrown by Express middleware before Nest sees the request (e.g. body-parser).
    const e = exception as { status?: number; statusCode?: number; type?: string; message?: string; stack?: string };
    const status = e?.status ?? e?.statusCode;
    if (e?.type === 'entity.too.large') {
      res.status(413).json({ error: GENERIC[413] });
      return;
    }
    if (typeof status === 'number' && status >= 400 && status < 500) {
      res.status(status).json({ error: GENERIC[status] ?? 'Invalid request.' });
      return;
    }

    this.logger.error(
      JSON.stringify({ path: req?.originalUrl, message: e?.message, stack: e?.stack?.split('\n').slice(0, 4) }),
    );
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}
