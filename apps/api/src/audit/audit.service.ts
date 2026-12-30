import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';

export interface AuditEntryInput {
  actorType: 'user' | 'agent' | 'system';
  actorUserId?: string | null;
  agentRunId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  status: 'success' | 'rejected' | 'failed' | 'pending_approval';
  details?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  constructor(private readonly db: DatabaseService) {}

  async logInTx(client: PoolClient, orgId: string, entry: AuditEntryInput): Promise<void> {
    await client.query(
      `INSERT INTO audit_logs (
         organization_id, actor_type, actor_user_id, agent_run_id,
         action, resource_type, resource_id, status, details
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
      [
        orgId,
        entry.actorType,
        entry.actorUserId ?? null,
        entry.agentRunId ?? null,
        entry.action,
        entry.resourceType,
        entry.resourceId ?? null,
        entry.status,
        JSON.stringify(entry.details ?? {}),
      ],
    );
  }

  async log(orgId: string, entry: AuditEntryInput): Promise<void> {
    await this.db.withTenantTx(orgId, (client) => this.logInTx(client, orgId, entry));
  }

  async list(orgId: string, limit = 100, offset = 0) {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const safeOffset = Math.max(offset, 0);
    return this.db.tenant(
      orgId,
      `SELECT id, actor_type, actor_user_id, agent_run_id, action, resource_type, resource_id, status, details, created_at
       FROM audit_logs
       ORDER BY created_at DESC
       LIMIT $1 OFFSET $2`,
      [safeLimit, safeOffset],
    );
  }
}
