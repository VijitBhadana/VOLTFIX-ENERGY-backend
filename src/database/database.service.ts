import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Pool, QueryResult, QueryResultRow } from 'pg';
import { ApiError } from '../common/api-error';
import { APP_CONFIG, AppConfig } from '../config/config';
import { runMigrations } from './migrator';
import { buildPoolConfig } from './pool-config';

/** One shared pg connection pool (Supabase PostgreSQL in production). */
@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Database');
  private readonly pool: Pool | null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.pool = config.database.url ? new Pool(buildPoolConfig(config.database)) : null;
    // An idle client can drop (network blip, pooler restart). Log it instead of crashing the process.
    this.pool?.on('error', (e) => this.logger.error(`idle client error: ${e.message}`));
  }

  get configured(): boolean {
    return this.pool !== null;
  }

  async onModuleInit(): Promise<void> {
    if (!this.pool) {
      this.logger.warn('DATABASE_URL is not set: endpoints that store data will answer 503 until you add it to backend/.env');
      return;
    }
    if (!this.config.database.autoMigrate) return;
    try {
      await runMigrations(this.pool, (m) => this.logger.log(m));
    } catch (e) {
      // Keep serving (health, calculator); /api/health?deep=1 shows the database problem.
      this.logger.error(`could not run migrations: ${(e as Error).message}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }

  async query<R extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []): Promise<QueryResult<R>> {
    if (!this.pool) {
      throw new ApiError(503, 'The database is not configured yet. Please try again later.');
    }
    return this.pool.query<R>(text, params);
  }

  async ping(): Promise<void> {
    await this.query('select 1');
  }
}
