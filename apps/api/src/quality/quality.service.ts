import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { DatabaseService } from '../database/database.service';
import { CreateQualityCheckDto, DecideQualityCheckDto } from './quality.dto';

@Injectable()
export class QualityService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async list(orgId: string) {
    return this.db.tenant(
      orgId,
      `SELECT qc.*,
              pb.batch_number,
              pb.order_id,
              o.order_number,
              psi.stage_name,
              COALESCE((SELECT json_agg(qd ORDER BY qd.created_at)
                        FROM quality_defects qd
                        WHERE qd.organization_id = qc.organization_id AND qd.quality_check_id = qc.id), '[]') AS defects,
              COALESCE((SELECT json_agg(qcr ORDER BY qcr.created_at)
                        FROM quality_check_results qcr
                        WHERE qcr.organization_id = qc.organization_id AND qcr.quality_check_id = qc.id), '[]') AS results
       FROM quality_checks qc
       JOIN production_batches pb ON pb.organization_id = qc.organization_id AND pb.id = qc.batch_id
       JOIN orders o ON o.organization_id = pb.organization_id AND o.id = pb.order_id
       JOIN production_stage_instances psi ON psi.organization_id = qc.organization_id AND psi.id = qc.stage_instance_id
       ORDER BY qc.checked_at DESC`,
    );
  }

  async recordCheck(orgId: string, userId: string, b: CreateQualityCheckDto) {
    if (b.passedQuantity + b.rejectedQuantity + b.reworkQuantity !== b.inspectedQuantity) {
      throw new BadRequestException(
        'passedQuantity + rejectedQuantity + reworkQuantity must equal inspectedQuantity',
      );
    }

    return this.db.withTenantTx(orgId, async (client) => {
      const stage = (
        await client.query(
          `SELECT psi.*, pb.order_id FROM production_stage_instances psi
           JOIN production_batches pb ON pb.organization_id = psi.organization_id AND pb.id = psi.batch_id
           WHERE psi.organization_id = $1 AND psi.id = $2`,
          [orgId, b.stageInstanceId],
        )
      ).rows[0];
      if (!stage) throw new NotFoundException('Stage instance not found');

      let status = b.status;
      if (!status) {
        if (b.rejectedQuantity > 0 && b.passedQuantity === 0 && b.reworkQuantity === 0) status = 'rejected';
        else if (b.reworkQuantity > 0 || b.rejectedQuantity > 0) status = 'rework_required';
        else status = 'passed';
      }

      const check = (
        await client.query(
          `INSERT INTO quality_checks (
             organization_id, batch_id, stage_instance_id, inspector_user_id, inspector_name,
             inspected_quantity, passed_quantity, rejected_quantity, rework_quantity, status, notes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING *`,
          [
            orgId,
            stage.batch_id,
            stage.id,
            userId,
            b.inspectorName.trim(),
            b.inspectedQuantity,
            b.passedQuantity,
            b.rejectedQuantity,
            b.reworkQuantity,
            status,
            b.notes?.trim() ?? null,
          ],
        )
      ).rows[0];

      const defects = [];
      if (b.defects?.length) {
        for (const d of b.defects) {
          const row = (
            await client.query(
              `INSERT INTO quality_defects (organization_id, quality_check_id, defect_code, description, severity, quantity)
               VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
              [orgId, check.id, d.defectCode.trim().toUpperCase(), d.description.trim(), d.severity, d.quantity],
            )
          ).rows[0];
          defects.push(row);
        }
      }

      const results = [];
      if (b.results?.length) {
        for (const r of b.results) {
          const row = (
            await client.query(
              `INSERT INTO quality_check_results (organization_id, quality_check_id, criterion, result, measured_value, notes)
               VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
              [orgId, check.id, r.criterion.trim(), r.result, r.measuredValue?.trim() ?? null, r.notes?.trim() ?? null],
            )
          ).rows[0];
          results.push(row);
        }
      }

      if (status === 'rework_required' || status === 'rejected') {
        await client.query(
          `UPDATE production_stage_instances
           SET status = 'rework', rework_quantity = rework_quantity + $3, rejected_quantity = rejected_quantity + $4, updated_at = now()
           WHERE organization_id = $1 AND id = $2`,
          [orgId, stage.id, b.reworkQuantity, b.rejectedQuantity],
        );
        await client.query(
          `UPDATE production_batches SET status = 'qc_hold', updated_at = now() WHERE organization_id = $1 AND id = $2`,
          [orgId, stage.batch_id],
        );
        await client.query(
          `UPDATE orders SET status = 'qc_hold', updated_at = now() WHERE organization_id = $1 AND id = $2 AND status = 'in_production'`,
          [orgId, stage.order_id],
        );
      }

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: userId,
        action: 'quality_check.recorded',
        resourceType: 'quality_check',
        resourceId: check.id,
        status: 'success',
        details: {
          stageInstanceId: stage.id,
          status,
          passedQuantity: b.passedQuantity,
          reworkQuantity: b.reworkQuantity,
          rejectedQuantity: b.rejectedQuantity,
        },
      });

      return { check, defects, results };
    });
  }

  async decideCheck(orgId: string, checkId: string, userId: string, b: DecideQualityCheckDto) {
    return this.db.withTenantTx(orgId, async (client) => {
      const existing = (
        await client.query(
          `SELECT qc.*, pb.order_id FROM quality_checks qc
           JOIN production_batches pb ON pb.organization_id = qc.organization_id AND pb.id = qc.batch_id
           WHERE qc.organization_id = $1 AND qc.id = $2 FOR UPDATE`,
          [orgId, checkId],
        )
      ).rows[0];
      if (!existing) throw new NotFoundException('Quality check not found');

      const updated = (
        await client.query(
          `UPDATE quality_checks
           SET status = $3, notes = COALESCE($4, notes), updated_at = now()
           WHERE organization_id = $1 AND id = $2
           RETURNING *`,
          [orgId, checkId, b.status, b.notes?.trim() ?? null],
        )
      ).rows[0];

      if (b.status === 'passed') {
        await client.query(
          `UPDATE production_batches SET status = 'in_progress', updated_at = now()
           WHERE organization_id = $1 AND id = $2 AND status = 'qc_hold'`,
          [orgId, existing.batch_id],
        );
        await client.query(
          `UPDATE orders SET status = 'in_production', updated_at = now()
           WHERE organization_id = $1 AND id = $2 AND status = 'qc_hold'`,
          [orgId, existing.order_id],
        );
      } else {
        await client.query(
          `UPDATE production_stage_instances SET status = 'rework', updated_at = now()
           WHERE organization_id = $1 AND id = $2`,
          [orgId, existing.stage_instance_id],
        );
        await client.query(
          `UPDATE production_batches SET status = 'qc_hold', updated_at = now()
           WHERE organization_id = $1 AND id = $2`,
          [orgId, existing.batch_id],
        );
      }

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: userId,
        action: 'quality_check.decided',
        resourceType: 'quality_check',
        resourceId: checkId,
        status: 'success',
        details: { previousStatus: existing.status, newStatus: b.status },
      });

      return updated;
    });
  }
}
