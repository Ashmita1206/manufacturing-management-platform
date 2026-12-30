import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { DatabaseService } from '../database/database.service';
import { AdvanceStageDto, CreateAssignmentDto, StartBatchDto, UpdateStageProgressDto } from './production.dto';

@Injectable()
export class ProductionService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async startBatch(orgId: string, userId: string, b: StartBatchDto) {
    return this.db.withTenantTx(orgId, async (client) => {
      const order = (
        await client.query(`SELECT * FROM orders WHERE organization_id = $1 AND id = $2 FOR UPDATE`, [
          orgId,
          b.orderId,
        ])
      ).rows[0];
      if (!order) throw new NotFoundException('Order not found');

      let workflowId = b.workflowId ?? order.workflow_id;
      if (!workflowId) {
        const defWf = (
          await client.query(
            `SELECT id FROM production_workflows WHERE organization_id = $1 AND active = true ORDER BY is_default DESC, created_at ASC LIMIT 1`,
            [orgId],
          )
        ).rows[0];
        if (!defWf) throw new BadRequestException('No active production workflow configured for organization');
        workflowId = defWf.id;
      }

      const wfStages = (
        await client.query(
          `SELECT * FROM production_workflow_stages WHERE organization_id = $1 AND workflow_id = $2 AND active = true ORDER BY position ASC`,
          [orgId, workflowId],
        )
      ).rows;
      if (wfStages.length === 0) {
        throw new BadRequestException('Selected production workflow has no active stages');
      }

      const plannedQty = b.plannedQuantity ?? order.quantity;
      const batchNo =
        b.batchNumber?.trim().toUpperCase() ||
        `BATCH-${order.order_number}-${Date.now().toString(36).toUpperCase()}`;

      const batch = (
        await client.query(
          `INSERT INTO production_batches (
             organization_id, order_id, workflow_id, unit_id, batch_number, planned_quantity, status, started_at
           ) VALUES ($1, $2, $3, $4, $5, $6, 'in_progress', now())
           RETURNING *`,
          [orgId, order.id, workflowId, b.unitId ?? order.unit_id ?? null, batchNo, plannedQty],
        )
      ).rows[0];

      const stageInstances = [];
      let cursorStart = new Date();
      for (let i = 0; i < wfStages.length; i++) {
        const st = wfStages[i];
        const slaMs = (Number(st.sla_hours) || 24) * 3600 * 1000;
        const plannedEnd = new Date(cursorStart.getTime() + slaMs);
        const status = i === 0 ? 'in_progress' : 'pending';
        const inst = (
          await client.query(
            `INSERT INTO production_stage_instances (
               organization_id, batch_id, workflow_stage_id, department_id, stage_name, position,
               status, planned_quantity, planned_start_at, planned_end_at, actual_start_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
             RETURNING *`,
            [
              orgId,
              batch.id,
              st.id,
              st.department_id ?? null,
              st.name,
              st.position,
              status,
              plannedQty,
              cursorStart.toISOString(),
              plannedEnd.toISOString(),
              i === 0 ? new Date().toISOString() : null,
            ],
          )
        ).rows[0];
        stageInstances.push(inst);
        cursorStart = plannedEnd;
      }

      if (order.status === 'received') {
        await client.query(
          `UPDATE orders SET status = 'in_production', workflow_id = COALESCE(workflow_id, $3), updated_at = now()
           WHERE organization_id = $1 AND id = $2`,
          [orgId, order.id, workflowId],
        );
        await client.query(
          `INSERT INTO order_status_history (
             organization_id, order_id, previous_status, new_status, changed_by_user_id, reason, source
           ) VALUES ($1, $2, $3, 'in_production', $4, $5, 'user')`,
          [orgId, order.id, order.status, userId, `Batch ${batch.batch_number} started`],
        );
      }

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: userId,
        action: 'production_batch.started',
        resourceType: 'production_batch',
        resourceId: batch.id,
        status: 'success',
        details: { orderId: order.id, batchNumber: batch.batch_number, stagesCreated: stageInstances.length },
      });

      return { batch, stageInstances };
    });
  }

  async listBatches(orgId: string) {
    return this.db.withTenantTx(orgId, async (client) => {
      const batches = (
        await client.query(
          `SELECT pb.*, o.order_number, o.buyer_name, o.expected_delivery_date, o.status AS order_status,
                  pw.name AS workflow_name
           FROM production_batches pb
           JOIN orders o ON o.organization_id = pb.organization_id AND o.id = pb.order_id
           JOIN production_workflows pw ON pw.organization_id = pb.organization_id AND pw.id = pb.workflow_id
           ORDER BY pb.created_at DESC`,
        )
      ).rows;

      const stages = batches.length
        ? (
            await client.query(
              `SELECT psi.*, d.name AS department_name, d.code AS department_code, d.daily_capacity_units,
                      pws.required, pws.needs_qc, pws.sla_hours
               FROM production_stage_instances psi
               JOIN production_workflow_stages pws
                 ON pws.organization_id = psi.organization_id AND pws.id = psi.workflow_stage_id
               LEFT JOIN departments d ON d.organization_id = psi.organization_id AND d.id = psi.department_id
               WHERE psi.organization_id = $1 AND psi.batch_id = ANY($2::uuid[])
               ORDER BY psi.batch_id, psi.position ASC`,
              [orgId, batches.map((b) => b.id)],
            )
          ).rows
        : [];

      const assignments = batches.length
        ? (
            await client.query(
              `SELECT pa.*, d.name AS department_name
               FROM production_assignments pa
               JOIN production_stage_instances psi
                 ON psi.organization_id = pa.organization_id AND psi.id = pa.stage_instance_id
               LEFT JOIN departments d ON d.organization_id = pa.organization_id AND d.id = pa.department_id
               WHERE pa.organization_id = $1 AND psi.batch_id = ANY($2::uuid[])
               ORDER BY pa.created_at DESC`,
              [orgId, batches.map((b) => b.id)],
            )
          ).rows
        : [];

      return batches.map((batch) => {
        const batchStages = stages.filter((s) => s.batch_id === batch.id);
        return {
          ...batch,
          stages: batchStages.map((st) => ({
            ...st,
            pending_quantity: Math.max(0, st.planned_quantity - st.completed_quantity - st.rejected_quantity),
            assignments: assignments.filter((a) => a.stage_instance_id === st.id),
          })),
        };
      });
    });
  }

  async getBatchProgress(orgId: string, batchId: string) {
    const all = await this.listBatches(orgId);
    const match = all.find((b) => b.id === batchId);
    if (!match) throw new NotFoundException('Production batch not found');
    return match;
  }

  async updateStageProgress(
    orgId: string,
    stageInstanceId: string,
    userId: string,
    b: UpdateStageProgressDto,
    source: 'user' | 'agent' = 'user',
    agentRunId?: string,
  ) {
    return this.db.withTenantTx(orgId, async (client) => {
      if (b.idempotencyKey) {
        const existingUpdate = (
          await client.query(
            `SELECT * FROM production_updates WHERE organization_id = $1 AND idempotency_key = $2`,
            [orgId, b.idempotencyKey],
          )
        ).rows[0];
        if (existingUpdate) {
          const st = (
            await client.query(`SELECT * FROM production_stage_instances WHERE organization_id = $1 AND id = $2`, [
              orgId,
              stageInstanceId,
            ])
          ).rows[0];
          return { idempotentReuse: true, update: existingUpdate, stageInstance: st };
        }
      }

      const stage = (
        await client.query(
          `SELECT psi.*, pws.needs_qc, pws.required, pws.workflow_id
           FROM production_stage_instances psi
           JOIN production_workflow_stages pws
             ON pws.organization_id = psi.organization_id AND pws.id = psi.workflow_stage_id
           WHERE psi.organization_id = $1 AND psi.id = $2
           FOR UPDATE OF psi`,
          [orgId, stageInstanceId],
        )
      ).rows[0];
      if (!stage) throw new NotFoundException('Production stage instance not found');

      // Enforce prerequisite stage dependencies before starting/completing work
      const cDelta = b.completedDelta ?? 0;
      const rDelta = b.rejectedDelta ?? 0;
      const rwDelta = b.reworkDelta ?? 0;

      if (cDelta > 0 || b.status === 'in_progress' || b.status === 'completed') {
        const blockingDeps = (
          await client.query(
            `SELECT dep_psi.stage_name, dep_psi.status, sd.dependency_type
             FROM stage_dependencies sd
             JOIN production_stage_instances dep_psi
               ON dep_psi.organization_id = sd.organization_id
              AND dep_psi.workflow_stage_id = sd.depends_on_stage_id
              AND dep_psi.batch_id = $3
             WHERE sd.organization_id = $1 AND sd.stage_id = $2
               AND dep_psi.status NOT IN ('completed', 'skipped')`,
            [orgId, stage.workflow_stage_id, stage.batch_id],
          )
        ).rows;
        if (blockingDeps.length > 0) {
          throw new BadRequestException(
            `Cannot progress stage ${stage.stage_name}; prerequisite stages incomplete: ${blockingDeps
              .map((d) => `${d.stage_name} (${d.status})`)
              .join(', ')}`,
          );
        }
      }

      const nextCompleted = stage.completed_quantity + cDelta;
      const nextRejected = stage.rejected_quantity + rDelta;
      const nextRework = stage.rework_quantity + rwDelta;
      if (nextCompleted + nextRejected > stage.planned_quantity) {
        throw new BadRequestException(
          `Completed (${nextCompleted}) + Rejected (${nextRejected}) cannot exceed planned quantity (${stage.planned_quantity})`,
        );
      }

      let nextStatus = b.status ?? stage.status;
      if (!b.status) {
        if (rwDelta > 0) nextStatus = 'rework';
        else if (nextCompleted + nextRejected >= stage.planned_quantity && stage.planned_quantity > 0) {
          nextStatus = 'completed';
        } else if (cDelta > 0 && stage.status === 'pending') {
          nextStatus = 'in_progress';
        }
      }

      if (nextStatus === 'completed' && stage.needs_qc) {
        const passedQc = (
          await client.query<{ passed: string }>(
            `SELECT COALESCE(sum(passed_quantity), 0) AS passed
             FROM quality_checks
             WHERE organization_id = $1 AND stage_instance_id = $2 AND status = 'passed'`,
            [orgId, stageInstanceId],
          )
        ).rows[0];
        if (Number(passedQc?.passed ?? 0) === 0) {
          throw new BadRequestException(`Stage ${stage.stage_name} requires a passed quality inspection before completion`);
        }
      }

      const updatedStage = (
        await client.query(
          `UPDATE production_stage_instances
           SET completed_quantity = $3,
               rejected_quantity = $4,
               rework_quantity = $5,
               status = $6,
               actual_start_at = COALESCE(actual_start_at, CASE WHEN $6::text IN ('in_progress','completed','delayed','rework') THEN now() ELSE NULL END),
               actual_end_at = CASE WHEN $6::text = 'completed' THEN COALESCE(actual_end_at, now()) ELSE actual_end_at END,
               delay_reason = COALESCE($7, delay_reason),
               stage_notes = COALESCE($8, stage_notes),
               updated_at = now()
           WHERE organization_id = $1 AND id = $2
           RETURNING *`,
          [
            orgId,
            stageInstanceId,
            nextCompleted,
            nextRejected,
            nextRework,
            nextStatus,
            b.delayReason?.trim() ?? null,
            b.notes?.trim() ?? null,
          ],
        )
      ).rows[0];

      const updateRow = (
        await client.query(
          `INSERT INTO production_updates (
             organization_id, batch_id, stage_instance_id, recorded_by_user_id,
             completed_delta, rejected_delta, rework_delta, status_after, delay_reason, notes, idempotency_key
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING *`,
          [
            orgId,
            stage.batch_id,
            stageInstanceId,
            userId,
            cDelta,
            rDelta,
            rwDelta,
            nextStatus,
            b.delayReason?.trim() ?? null,
            b.notes?.trim() ?? null,
            b.idempotencyKey ?? null,
          ],
        )
      ).rows[0];

      // Sync batch & order summary status if stage is delayed / rework / completed
      if (nextStatus === 'delayed') {
        await client.query(
          `UPDATE production_batches SET status = 'delayed', updated_at = now() WHERE organization_id = $1 AND id = $2`,
          [orgId, stage.batch_id],
        );
      } else if (nextStatus === 'rework') {
        await client.query(
          `UPDATE production_batches SET status = 'qc_hold', updated_at = now() WHERE organization_id = $1 AND id = $2`,
          [orgId, stage.batch_id],
        );
      }

      await this.audit.logInTx(client, orgId, {
        actorType: source,
        actorUserId: userId,
        agentRunId: agentRunId ?? null,
        action: 'production_stage.updated',
        resourceType: 'production_stage_instance',
        resourceId: stageInstanceId,
        status: 'success',
        details: {
          stageName: stage.stage_name,
          completedDelta: cDelta,
          rejectedDelta: rDelta,
          reworkDelta: rwDelta,
          statusAfter: nextStatus,
        },
      });

      return { idempotentReuse: false, update: updateRow, stageInstance: updatedStage };
    });
  }

  async advanceToNextStage(
    orgId: string,
    batchId: string,
    userId: string,
    b: AdvanceStageDto,
    source: 'user' | 'agent' = 'user',
    agentRunId?: string,
  ) {
    return this.db.withTenantTx(orgId, async (client) => {
      const stages = (
        await client.query(
          `SELECT psi.*, pws.required, pws.needs_qc
           FROM production_stage_instances psi
           JOIN production_workflow_stages pws
             ON pws.organization_id = psi.organization_id AND pws.id = psi.workflow_stage_id
           WHERE psi.organization_id = $1 AND psi.batch_id = $2
           ORDER BY psi.position ASC
           FOR UPDATE OF psi`,
          [orgId, batchId],
        )
      ).rows;
      if (stages.length === 0) throw new NotFoundException('Batch has no stage instances');

      const nextPending = stages.find((s) => s.status === 'pending');
      if (!nextPending) {
        const allDone = stages.every((s) => !s.required || s.status === 'completed' || s.status === 'skipped');
        if (!allDone) {
          throw new BadRequestException('No pending eligible stage found; active or delayed stages remain');
        }
        const batch = (
          await client.query(
            `UPDATE production_batches SET status = 'completed', completed_at = now(), updated_at = now()
             WHERE organization_id = $1 AND id = $2 RETURNING *`,
            [orgId, batchId],
          )
        ).rows[0];
        return { advancedTo: null, batchCompleted: true, batch };
      }

      // Check dependencies and prior required stages
      const priorIncomplete = stages.filter(
        (s) => s.position < nextPending.position && s.required && !['completed', 'skipped'].includes(s.status),
      );
      if (priorIncomplete.length > 0) {
        throw new BadRequestException(
          `Cannot advance to ${nextPending.stage_name}; prior required stages incomplete: ${priorIncomplete
            .map((s) => `${s.stage_name} (${s.status})`)
            .join(', ')}`,
        );
      }

      const blockingDeps = (
        await client.query(
          `SELECT dep_psi.stage_name, dep_psi.status
           FROM stage_dependencies sd
           JOIN production_stage_instances dep_psi
             ON dep_psi.organization_id = sd.organization_id
            AND dep_psi.workflow_stage_id = sd.depends_on_stage_id
            AND dep_psi.batch_id = $3
           WHERE sd.organization_id = $1 AND sd.stage_id = $2
             AND dep_psi.status NOT IN ('completed', 'skipped')`,
          [orgId, nextPending.workflow_stage_id, batchId],
        )
      ).rows;
      if (blockingDeps.length > 0) {
        throw new BadRequestException(
          `Cannot advance to ${nextPending.stage_name}; dependency stages incomplete: ${blockingDeps
            .map((d) => `${d.stage_name} (${d.status})`)
            .join(', ')}`,
        );
      }

      const activated = (
        await client.query(
          `UPDATE production_stage_instances
           SET status = 'in_progress', actual_start_at = COALESCE(actual_start_at, now()),
               stage_notes = COALESCE($3, stage_notes), updated_at = now()
           WHERE organization_id = $1 AND id = $2
           RETURNING *`,
          [orgId, nextPending.id, b.notes?.trim() ?? null],
        )
      ).rows[0];

      await client.query(
        `UPDATE production_batches SET status = 'in_progress', updated_at = now() WHERE organization_id = $1 AND id = $2`,
        [orgId, batchId],
      );

      await this.audit.logInTx(client, orgId, {
        actorType: source,
        actorUserId: userId,
        agentRunId: agentRunId ?? null,
        action: 'production_batch.advanced_stage',
        resourceType: 'production_stage_instance',
        resourceId: activated.id,
        status: 'success',
        details: { batchId, stageName: activated.stage_name, position: activated.position },
      });

      return { advancedTo: activated, batchCompleted: false };
    });
  }

  async assignStage(
    orgId: string,
    stageInstanceId: string,
    userId: string,
    b: CreateAssignmentDto,
    source: 'user' | 'agent' = 'user',
    agentRunId?: string,
  ) {
    return this.db.withTenantTx(orgId, async (client) => {
      if (b.idempotencyKey) {
        const existing = (
          await client.query(
            `SELECT * FROM production_assignments WHERE organization_id = $1 AND idempotency_key = $2`,
            [orgId, b.idempotencyKey],
          )
        ).rows[0];
        if (existing) return { idempotentReuse: true, assignment: existing };
      }

      const stage = (
        await client.query(`SELECT * FROM production_stage_instances WHERE organization_id = $1 AND id = $2`, [
          orgId,
          stageInstanceId,
        ])
      ).rows[0];
      if (!stage) throw new NotFoundException('Stage instance not found');

      const dept = (
        await client.query(`SELECT * FROM departments WHERE organization_id = $1 AND id = $2`, [orgId, b.departmentId])
      ).rows[0];
      if (!dept) throw new NotFoundException('Department not found');

      const assignment = (
        await client.query(
          `INSERT INTO production_assignments (
             organization_id, stage_instance_id, department_id, worker_name, worker_code,
             assigned_quantity, shift_name, status, assigned_by_user_id, notes, idempotency_key
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8, $9, $10)
           RETURNING *`,
          [
            orgId,
            stageInstanceId,
            b.departmentId,
            b.workerName?.trim() ?? null,
            b.workerCode?.trim() ?? null,
            b.assignedQuantity,
            b.shiftName?.trim() || 'day',
            userId,
            b.notes?.trim() ?? null,
            b.idempotencyKey ?? null,
          ],
        )
      ).rows[0];

      await client.query(
        `UPDATE production_stage_instances SET department_id = $3, updated_at = now()
         WHERE organization_id = $1 AND id = $2`,
        [orgId, stageInstanceId, b.departmentId],
      );

      await this.audit.logInTx(client, orgId, {
        actorType: source,
        actorUserId: userId,
        agentRunId: agentRunId ?? null,
        action: 'production_stage.assigned',
        resourceType: 'production_assignment',
        resourceId: assignment.id,
        status: 'success',
        details: {
          stageInstanceId,
          departmentCode: dept.code,
          assignedQuantity: b.assignedQuantity,
          workerName: b.workerName ?? null,
        },
      });

      return { idempotentReuse: false, assignment };
    });
  }

  async listDelayedStages(orgId: string) {
    return this.db.tenant(
      orgId,
      `SELECT psi.*, pb.batch_number, pb.order_id, o.order_number, o.buyer_name, o.expected_delivery_date,
              d.name AS department_name, d.code AS department_code, d.daily_capacity_units,
              (psi.planned_quantity - psi.completed_quantity - psi.rejected_quantity) AS pending_quantity
       FROM production_stage_instances psi
       JOIN production_batches pb ON pb.organization_id = psi.organization_id AND pb.id = psi.batch_id
       JOIN orders o ON o.organization_id = pb.organization_id AND o.id = pb.order_id
       LEFT JOIN departments d ON d.organization_id = psi.organization_id AND d.id = psi.department_id
       WHERE psi.status IN ('delayed', 'rework', 'paused')
          OR (psi.planned_end_at IS NOT NULL AND psi.planned_end_at < now() AND psi.status NOT IN ('completed', 'skipped'))
       ORDER BY o.expected_delivery_date ASC NULLS LAST, psi.position ASC`,
    );
  }
}
