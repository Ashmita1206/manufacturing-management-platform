import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  DurableRunCheckpoint,
  DurableRunCreate,
  DurableRunPatch,
  DurableRunRecord,
  DurableRunStatus,
  DurableRunStore,
} from '@future-agi/omega-core';
import { DatabaseService } from '../database/database.service';
import type { OmegaModule } from './omega-loader';

@Injectable()
export class OmegaPgStoreService {
  constructor(private readonly db: DatabaseService) {}

  forOrg(orgId: string, om: OmegaModule): DurableRunStore {
    const db = this.db;

    return {
      async create(run: DurableRunCreate): Promise<DurableRunRecord> {
        const record = await new om.InMemoryDurableRunStore().create(run);

        await db.tenant(
          orgId,
          `INSERT INTO omega_durable_runs (organization_id, run_id, status, payload)
           VALUES ($1, $2, $3, $4::jsonb)
           ON CONFLICT (organization_id, run_id)
           DO UPDATE SET status = EXCLUDED.status, payload = EXCLUDED.payload, updated_at = now()`,
          [orgId, record.id, record.status, JSON.stringify(record)],
        );
        return record;
      },

      async get(id: string): Promise<DurableRunRecord | undefined> {
        const rows = await db.tenant<{ payload: DurableRunRecord }>(
          orgId,
          `SELECT payload FROM omega_durable_runs WHERE organization_id = $1 AND run_id = $2`,
          [orgId, id],
        );
        return rows[0]?.payload;
      },

      async list(status?: DurableRunStatus): Promise<DurableRunRecord[]> {
        if (status) {
          const rows = await db.tenant<{ payload: DurableRunRecord }>(
            orgId,
            `SELECT payload FROM omega_durable_runs WHERE organization_id = $1 AND status = $2 ORDER BY updated_at DESC LIMIT 100`,
            [orgId, status],
          );
          return rows.map((r) => r.payload);
        }
        const rows = await db.tenant<{ payload: DurableRunRecord }>(
          orgId,
          `SELECT payload FROM omega_durable_runs WHERE organization_id = $1 ORDER BY updated_at DESC LIMIT 100`,
          [orgId],
        );
        return rows.map((r) => r.payload);
      },

      async update(id: string, patch: DurableRunPatch): Promise<DurableRunRecord> {
        return db.withTenantTx(orgId, async (client) => {
          const existing = (
            await client.query<{ payload: DurableRunRecord }>(
              `SELECT payload FROM omega_durable_runs WHERE organization_id = $1 AND run_id = $2 FOR UPDATE`,
              [orgId, id],
            )
          ).rows[0]?.payload;
          if (!existing) {
            throw new Error(`Durable run not found: ${id}`);
          }
          const merged: DurableRunRecord = {
            ...existing,
            ...patch,
            id: existing.id,
            updatedAt: new Date().toISOString(),
          };
          await client.query(
            `UPDATE omega_durable_runs
             SET status = $3, payload = $4::jsonb, updated_at = now()
             WHERE organization_id = $1 AND run_id = $2`,
            [orgId, id, merged.status, JSON.stringify(merged)],
          );
          return merged;
        });
      },

      async checkpoint(id: string, cp: Omit<DurableRunCheckpoint, 'id' | 'createdAt'>): Promise<DurableRunRecord> {
        return db.withTenantTx(orgId, async (client) => {
          const existing = (
            await client.query<{ payload: DurableRunRecord }>(
              `SELECT payload FROM omega_durable_runs WHERE organization_id = $1 AND run_id = $2 FOR UPDATE`,
              [orgId, id],
            )
          ).rows[0]?.payload;
          if (!existing) {
            throw new Error(`Durable run not found: ${id}`);
          }

          const checkpointRecord: DurableRunCheckpoint = {
            id: `chk_${randomUUID().replace(/-/g, '')}`,
            createdAt: new Date().toISOString(),
            ...cp,
          };
          const updated: DurableRunRecord = {
            ...existing,
            checkpoints: [...(existing.checkpoints ?? []), checkpointRecord],
            updatedAt: new Date().toISOString(),
          };
          await client.query(
            `UPDATE omega_durable_runs
             SET status = $3, payload = $4::jsonb, updated_at = now()
             WHERE organization_id = $1 AND run_id = $2`,
            [orgId, id, updated.status, JSON.stringify(updated)],
          );
          return updated;
        });
      },
    };
  }
}
