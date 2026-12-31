import 'reflect-metadata';
import { createServer } from 'node:http';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { ExpressAdapter, NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { loadConfig, loadEnvFiles } from './config/config';

async function bootstrap(): Promise<void> {
  loadEnvFiles();
  const config = loadConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(config), { bodyParser: false });
  configureApp(app, config);
  // Slow or stalled clients (slowloris) must not hold sockets open: headers within 10 s, the whole
  // request within 20 s, idle keep-alive sockets closed after 5 s. Node checks these only every
  // `connectionsCheckingInterval` (30 s by default, settable only when the server is created), so
  // the server Nest made is swapped for one created with a 1 s check.
  const adapter = app.getHttpAdapter() as ExpressAdapter;
  const server = createServer(
    { headersTimeout: 10_000, requestTimeout: 20_000, keepAliveTimeout: 5_000, connectionsCheckingInterval: 1_000, maxHeaderSize: 16_384 },
    adapter.getInstance(),
  );
  server.maxRequestsPerSocket = 1000;
  adapter.setHttpServer(server);
  await app.listen(config.port, '0.0.0.0');
  if (config.env === 'production' && !config.proxySecret) {
    Logger.warn('PROXY_SECRET is not set: anyone can call this API directly with a made-up IP address and get past the per-IP limits', 'Bootstrap');
  }
  Logger.log(`VoltFix API listening on http://localhost:${config.port}/api`, 'Bootstrap');
}

bootstrap().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
