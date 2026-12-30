import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { Pool, PoolClient, QueryResultRow } from 'pg';
import { AppConfig, formatError } from '../config/env.config';

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool: Pool;

  constructor(private readonly config: AppConfig) {
    this.pool = new Pool({
      connectionString: this.config.databaseUrl,
      max: this.config.dbPoolMax,
      connectionTimeoutMillis: 5000,
    });
    this.pool.on('error', (err) => {
      console.error('PostgreSQL pool error:', formatError(err));
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  async query<T extends QueryResultRow = any>(sql: string, args: unknown[] = []): Promise<T[]> {
    const res = await this.pool.query<T>(sql, args);
    return res.rows;
  }

  async one<T extends QueryResultRow = any>(sql: string, args: unknown[] = []): Promise<T | undefined> {
    const res = await this.pool.query<T>(sql, args);
    return res.rows[0];
  }

  /**
   * Executes a single parameterized SQL query inside a transaction-scoped RLS context.
   */
  async tenant<T extends QueryResultRow = any>(
    orgId: string,
    sql: string,
    args: unknown[] = [],
  ): Promise<T[]> {
    return this.withTenantTx(orgId, async (client) => {
      const { rows } = await client.query<T>(sql, args);
      return rows;
    });
  }

  /**
   * Runs a multi-statement unit of work within a single PostgreSQL transaction
   * with `app.org_id` locally scoped to the transaction.
   */
  async withTenantTx<T>(orgId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client: PoolClient = await this.pool.connect();
    let releaseErr: Error | undefined;
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e: any) {
      try {
        await client.query('ROLLBACK');
      } catch (rbErr: any) {
        releaseErr = rbErr instanceof Error ? rbErr : new Error(String(rbErr));
      }
      if (e?.code === '23505') throw new ConflictException(e?.detail || 'Duplicate resource');
      if (e?.code === '23503') throw new NotFoundException(e?.detail || 'Referenced resource not found');
      if (e?.code === '22P02' || e?.code === '23514') throw new BadRequestException(e?.message || 'Invalid input');
      throw e;
    } finally {
      client.release(releaseErr);
    }
  }

  private schemaFlags = {
    hasFinancialLedger: false,
    hasKnowledgeRegistry: false,
  };

  getSchemaCapabilities() {
    return { ...this.schemaFlags };
  }

  /**
   * Verifies at startup that the DB role cannot bypass RLS and required tables exist.
   */
  async verifyStartupSecurityAndSchema(): Promise<void> {
    const r = await this.one<{
      bad: boolean;
      ready: boolean;
      has_finance: boolean;
      has_knowledge: boolean;
    }>(
      `SELECT
         rolsuper OR rolbypassrls OR EXISTS(
           SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND pg_has_role(current_user, tableowner, 'member')
         ) AS bad,
         to_regclass('public.users') IS NOT NULL
           AND to_regclass('public.organizations') IS NOT NULL
           AND to_regclass('public.workflows') IS NOT NULL
           AND to_regclass('public.workflow_stages') IS NOT NULL
           AND to_regclass('public.refresh_tokens') IS NOT NULL
           AND to_regclass('public.orders') IS NOT NULL
           AND to_regclass('public.production_batches') IS NOT NULL
           AND to_regclass('public.agent_runs') IS NOT NULL AS ready,
         to_regclass('public.invoices') IS NOT NULL
           AND to_regclass('public.payment_transactions') IS NOT NULL AS has_finance,
         to_regclass('public.knowledge_documents') IS NOT NULL AS has_knowledge
       FROM pg_roles WHERE rolname = current_user`,
    );
    if (!r || r.bad) throw new Error('DATABASE_URL role can bypass row-level security');
    if (!r.ready) throw new Error('Database schema is not initialized; run SQL migrations first');
    this.schemaFlags = {
      hasFinancialLedger: Boolean(r.has_finance),
      hasKnowledgeRegistry: Boolean(r.has_knowledge),
    };
  }
}
