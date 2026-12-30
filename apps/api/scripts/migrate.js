#!/usr/bin/env node
/**
 * Safe transactional forward-only SQL migration runner.
 * Requires an admin PostgreSQL connection URL via DATABASE_ADMIN_URL (never uses app_api for DDL).
 * Never reruns migrations already recorded in public.schema_migrations.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Client } = require('pg');

const migrationsDir = path.resolve(__dirname, '../prisma/migrations');

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

async function main() {
  const adminUrl = process.env.DATABASE_ADMIN_URL?.trim();
  if (!adminUrl || !/^postgres(ql)?:\/\//i.test(adminUrl)) {
    throw new Error('DATABASE_ADMIN_URL must be set to an admin postgres:// or postgresql:// URL');
  }

  const client = new Client({ connectionString: adminUrl, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    const dirs = fs
      .readdirSync(migrationsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();

    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    // Backfill 0001_foundation and 0002_auth if schema already exists before tracking table was added
    const existingTables = await client.query(`
      SELECT
        to_regclass('public.organizations') IS NOT NULL AS has_foundation,
        to_regclass('public.refresh_tokens') IS NOT NULL AS has_auth
    `);
    const flags = existingTables.rows[0];
    if (flags?.has_foundation) {
      const fPath = path.join(migrationsDir, '0001_foundation', 'migration.sql');
      if (fs.existsSync(fPath)) {
        await client.query(
          `INSERT INTO public.schema_migrations (version, checksum) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING`,
          ['0001_foundation', sha256(fs.readFileSync(fPath, 'utf8'))],
        );
      }
    }
    if (flags?.has_auth) {
      const aPath = path.join(migrationsDir, '0002_auth', 'migration.sql');
      if (fs.existsSync(aPath)) {
        await client.query(
          `INSERT INTO public.schema_migrations (version, checksum) VALUES ($1, $2) ON CONFLICT (version) DO NOTHING`,
          ['0002_auth', sha256(fs.readFileSync(aPath, 'utf8'))],
        );
      }
    }

    const appliedRes = await client.query('SELECT version, checksum FROM public.schema_migrations');
    const applied = new Map(appliedRes.rows.map((r) => [r.version, r.checksum]));

    for (const version of dirs) {
      const sqlPath = path.join(migrationsDir, version, 'migration.sql');
      if (!fs.existsSync(sqlPath)) continue;
      const sql = fs.readFileSync(sqlPath, 'utf8');
      const checksum = sha256(sql);
      if (applied.has(version)) {
        console.log(`[skip] ${version} already applied`);
        continue;
      }

      console.log(`[apply] ${version}...`);
      const hasOuterTx = /^\s*BEGIN\s*;/i.test(sql);
      if (!hasOuterTx) await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO public.schema_migrations (version, checksum) VALUES ($1, $2)
           ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum`,
          [version, checksum],
        );
        if (!hasOuterTx) await client.query('COMMIT');
        console.log(`[ok] ${version}`);
      } catch (err) {
        if (!hasOuterTx) await client.query('ROLLBACK').catch(() => {});
        throw new Error(`Migration ${version} failed: ${err.message}`);
      }
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
