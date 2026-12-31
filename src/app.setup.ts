import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { onlyFromWebsite } from './common/client-ip';
import type { AppConfig } from './config/config';

/** Express "trust proxy": a hop count ("1"), true/false, or a comma list of addresses / subnets. */
export function trustProxyValue(v: string): number | boolean | string {
  if (/^\d+$/.test(v)) return Number(v);
  if (v === 'true' || v === 'false') return v === 'true';
  return v;
}

/** Everything main.ts and the e2e tests share, so tests exercise the real HTTP setup. */
export function configureApp(app: NestExpressApplication, config: AppConfig): NestExpressApplication {
  app.set('trust proxy', trustProxyValue(config.trustProxy));
  app.disable('x-powered-by');
  app.setGlobalPrefix('api');
  app.use(helmet());
  app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store'); // API answers are personal or live; never cache them
    next();
  });
  app.use(onlyFromWebsite(config.proxySecret));
  // Browsers calling the API directly (not through the Next.js proxy) need CORS; only listed origins get it.
  app.enableCors({
    origin: config.allowedOrigins,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600,
  });
  // Sign-up as a professional carries a photo (identity.ts: 2 MB, a third more as base64). Everything else is small.
  app.useBodyParser('json', { limit: '3mb', type: (req) => (req as { url?: string }).url?.split('?')[0] === '/api/auth/signup' && /^application\/json/i.test(req.headers['content-type'] ?? '') });
  app.useBodyParser('json', { limit: '32kb' });
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();
  return app;
}
