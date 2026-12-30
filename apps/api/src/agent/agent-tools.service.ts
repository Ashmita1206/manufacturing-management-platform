import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import type { JsonValue, ToolDefinition } from '@future-agi/omega-core';
import { AuditService } from '../audit/audit.service';
import { DatabaseService } from '../database/database.service';
import { FinanceService } from '../finance/finance.service';
import { InventoryService } from '../inventory/inventory.service';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { OrdersService } from '../orders/orders.service';
import { ProductionService } from '../production/production.service';
import { QualityService } from '../quality/quality.service';
import { loadOmega } from './omega-loader';
import { TraceAiService } from './traceai.service';

export interface AgentRunContext {
  orgId: string;
  userId: string;
  agentRunId: string;
  orderNumberHint?: string;
  orderIdHint?: string;
  simulateToolFailure?: string;
  simulatedFailOnce?: boolean;
  maxToolCalls?: number;
  toolCallCounter?: { count: number };
}

export const SENSITIVE_TOOL_PERMISSIONS: Record<string, string> = {
  reassign_production_stage: 'production.manage',
  update_stage_progress: 'production.manage',
  advance_production_stage: 'production.manage',
  reallocate_material: 'inventory.manage',
  draft_supplier_expedite: 'inventory.manage',
  update_order_schedule: 'orders.manage',
  record_payment_transaction: 'finance.manage',
};

@Injectable()
export class AgentToolsService {
  private transientFailuresLeft = new Set<string>();

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly orders: OrdersService,
    private readonly inventory: InventoryService,
    private readonly production: ProductionService,
    private readonly quality: QualityService,
    private readonly finance: FinanceService,
    private readonly knowledge: KnowledgeService,
    private readonly traceAi: TraceAiService,
  ) {}

  private async logToolExecution(
    ctx: AgentRunContext,
    toolName: string,
    input: Record<string, unknown>,
    idempotencyKey: string | null,
    fn: () => Promise<{ output: unknown; verifiedState?: unknown }>,
  ): Promise<Record<string, JsonValue>> {
    if (ctx.maxToolCalls && ctx.toolCallCounter) {
      ctx.toolCallCounter.count += 1;
      if (ctx.toolCallCounter.count > ctx.maxToolCalls) {
        throw new BadRequestException(`Agent tool-call budget exceeded (${ctx.maxToolCalls})`);
      }
    }
    const start = Date.now();
    return this.traceAi.withSpan(
      `agent.tool.${toolName}`,
      {
        'fi.span.kind': 'TOOL',
        'org.id': ctx.orgId,
        'agent.run.id': ctx.agentRunId,
        'tool.name': toolName,
        'idempotency.key': idempotencyKey ?? '',
      },
      async () => {
        if (idempotencyKey) {
          const existing = await this.db.tenant<{
            id: string;
            status: string;
            output_payload: Record<string, JsonValue> | null;
            verified_state: unknown;
          }>(
            ctx.orgId,
            `SELECT id, status, output_payload, verified_state
             FROM agent_tool_executions
             WHERE organization_id = $1 AND idempotency_key = $2 AND status = 'succeeded'`,
            [ctx.orgId, idempotencyKey],
          );
          if (existing[0]) {
            const reused = {
              ...(existing[0].output_payload ?? {}),
              idempotentReuse: true,
              originalExecutionId: existing[0].id,
              verifiedState: (existing[0].verified_state ?? null) as JsonValue,
            } as Record<string, JsonValue>;
            await this.db.tenant(
              ctx.orgId,
              `INSERT INTO agent_tool_executions (
                 organization_id, run_id, tool_name, idempotency_key, input_payload,
                 output_payload, status, verified_state, duration_ms
               ) VALUES ($1, $2, $3, NULL, $4::jsonb, $5::jsonb, 'reused', $6::jsonb, $7)`,
              [
                ctx.orgId,
                ctx.agentRunId,
                toolName,
                JSON.stringify(input),
                JSON.stringify(reused),
                JSON.stringify(existing[0].verified_state ?? null),
                Date.now() - start,
              ],
            );
            return reused;
          }
        }

        const execRow = (
          await this.db.tenant<{ id: string }>(
            ctx.orgId,
            `INSERT INTO agent_tool_executions (
               organization_id, run_id, tool_name, idempotency_key, input_payload, status
             ) VALUES ($1, $2, $3, $4, $5::jsonb, 'started')
             RETURNING id`,
            [ctx.orgId, ctx.agentRunId, toolName, idempotencyKey, JSON.stringify(input)],
          )
        )[0];

        try {
          if (ctx.simulateToolFailure && ctx.simulateToolFailure === toolName) {
            const onceKey = `${ctx.agentRunId}:${toolName}`;
            if (!ctx.simulatedFailOnce || !this.transientFailuresLeft.has(onceKey)) {
              if (ctx.simulatedFailOnce) this.transientFailuresLeft.add(onceKey);
              throw new Error(`Simulated backend tool failure in ${toolName}`);
            }
          }

          const { output, verifiedState } = await fn();
          const durationMs = Date.now() - start;
          await this.db.tenant(
            ctx.orgId,
            `UPDATE agent_tool_executions
             SET status = 'succeeded',
                 output_payload = $3::jsonb,
                 verified_state = $4::jsonb,
                 duration_ms = $5
             WHERE organization_id = $1 AND id = $2`,
            [
              ctx.orgId,
              execRow.id,
              JSON.stringify(output ?? {}),
              verifiedState !== undefined ? JSON.stringify(verifiedState) : null,
              durationMs,
            ],
          );
          return JSON.parse(JSON.stringify(output ?? {})) as Record<string, JsonValue>;
        } catch (err) {
          const durationMs = Date.now() - start;
          const message = err instanceof Error ? err.message : String(err);
          await this.db.tenant(
            ctx.orgId,
            `UPDATE agent_tool_executions
             SET status = 'failed', error_message = $3, duration_ms = $4
             WHERE organization_id = $1 AND id = $2`,
            [ctx.orgId, execRow.id, message, durationMs],
          );
          throw err;
        }
      },
    );
  }

  async getPermissionsSet(orgId: string, userId: string): Promise<Set<string>> {
    const row = await this.db.one<{ p: string[] | null }>('SELECT member_permissions($1,$2) AS p', [userId, orgId]);
    return new Set(row?.p ?? []);
  }

  async assertUserHasPermission(orgId: string, userId: string, permission: string): Promise<void> {
    const perms = await this.getPermissionsSet(orgId, userId);
    if (!perms.has(permission)) {
      throw new ForbiddenException(`User lacks required permission '${permission}' for this action`);
    }
  }

  async verifyOrderDatabaseState(orgId: string, orderId: string) {
    const bundle = await this.orders.getById(orgId, orderId);
    const assignments = await this.db.tenant(
      orgId,
      `SELECT pa.*, psi.stage_name, d.name AS department_name
       FROM production_assignments pa
       JOIN production_stage_instances psi ON psi.organization_id = pa.organization_id AND psi.id = pa.stage_instance_id
       JOIN production_batches pb ON pb.organization_id = psi.organization_id AND pb.id = psi.batch_id
       JOIN departments d ON d.organization_id = pa.organization_id AND d.id = pa.department_id
       WHERE pb.order_id = $1
       ORDER BY pa.created_at DESC`,
      [orderId],
    );
    return {
      verifiedAt: new Date().toISOString(),
      order: bundle.order,
      batches: bundle.batches,
      stageInstances: bundle.stageInstances,
      materialAllocations: bundle.materialAllocations,
      qualityChecks: bundle.qualityChecks,
      assignments,
    };
  }

  async executeSensitiveTool(
    ctx: AgentRunContext,
    toolName: string,
    args: Record<string, unknown>,
    idempotencyKey: string,
  ): Promise<{ result: Record<string, JsonValue>; verifiedState: Record<string, unknown> | null }> {
    const requiredPerm = SENSITIVE_TOOL_PERMISSIONS[toolName];
    if (!requiredPerm) {
      throw new BadRequestException(`Unknown or unsupported sensitive tool '${toolName}'`);
    }
    await this.assertUserHasPermission(ctx.orgId, ctx.userId, requiredPerm);

    const output = await this.logToolExecution(ctx, toolName, args, idempotencyKey, async () => {
      if (toolName === 'reassign_production_stage') {
        const stageInstanceId = String(args.stageInstanceId ?? '');
        const departmentId = String(args.departmentId ?? '');
        const assignedQuantity = Number(args.assignedQuantity ?? 0);
        const shiftName = args.shiftName ? String(args.shiftName) : 'overtime';
        const workerName = args.workerName ? String(args.workerName) : undefined;
        const notes = args.notes ? String(args.notes) : 'Reassigned via approved AI recovery action';

        const res = await this.production.assignStage(
          ctx.orgId,
          stageInstanceId,
          ctx.userId,
          { departmentId, assignedQuantity, shiftName, workerName, notes, idempotencyKey },
          'agent',
          ctx.agentRunId,
        );
        const orderRow = await this.db.tenant<{ order_id: string }>(
          ctx.orgId,
          `SELECT pb.order_id
           FROM production_stage_instances psi
           JOIN production_batches pb ON pb.organization_id = psi.organization_id AND pb.id = psi.batch_id
           WHERE psi.organization_id = $1 AND psi.id = $2`,
          [ctx.orgId, stageInstanceId],
        );
        const verifiedState = orderRow[0]
          ? await this.verifyOrderDatabaseState(ctx.orgId, orderRow[0].order_id)
          : null;
        return { output: res, verifiedState };
      }

      if (toolName === 'update_stage_progress') {
        const stageInstanceId = String(args.stageInstanceId ?? '');
        const res = await this.production.updateStageProgress(
          ctx.orgId,
          stageInstanceId,
          ctx.userId,
          {
            completedDelta: args.completedDelta !== undefined ? Number(args.completedDelta) : undefined,
            rejectedDelta: args.rejectedDelta !== undefined ? Number(args.rejectedDelta) : undefined,
            reworkDelta: args.reworkDelta !== undefined ? Number(args.reworkDelta) : undefined,
            status: args.status ? (String(args.status) as any) : undefined,
            delayReason: args.delayReason ? String(args.delayReason) : undefined,
            notes: args.notes ? String(args.notes) : 'Updated via approved AI recovery action',
            idempotencyKey,
          },
          'agent',
          ctx.agentRunId,
        );
        const orderRow = await this.db.tenant<{ order_id: string }>(
          ctx.orgId,
          `SELECT pb.order_id
           FROM production_stage_instances psi
           JOIN production_batches pb ON pb.organization_id = psi.organization_id AND pb.id = psi.batch_id
           WHERE psi.organization_id = $1 AND psi.id = $2`,
          [ctx.orgId, stageInstanceId],
        );
        const verifiedState = orderRow[0]
          ? await this.verifyOrderDatabaseState(ctx.orgId, orderRow[0].order_id)
          : null;
        return { output: res, verifiedState };
      }

      if (toolName === 'advance_production_stage') {
        const batchId = String(args.batchId ?? '');
        const res = await this.production.advanceToNextStage(
          ctx.orgId,
          batchId,
          ctx.userId,
          { notes: args.notes ? String(args.notes) : 'Advanced via approved AI recovery action' },
          'agent',
          ctx.agentRunId,
        );
        const batchRow = await this.db.tenant<{ order_id: string }>(
          ctx.orgId,
          `SELECT order_id FROM production_batches WHERE organization_id = $1 AND id = $2`,
          [ctx.orgId, batchId],
        );
        const verifiedState = batchRow[0]
          ? await this.verifyOrderDatabaseState(ctx.orgId, batchRow[0].order_id)
          : null;
        return { output: res, verifiedState };
      }

      if (toolName === 'reallocate_material') {
        const orderId = String(args.orderId ?? '');
        const materialId = String(args.materialId ?? '');
        const requiredQuantity = Number(args.requiredQuantity ?? 0);
        const res = await this.inventory.allocateForOrder(
          ctx.orgId,
          ctx.userId,
          {
            orderId,
            materialId,
            requiredQuantity,
            unitId: args.unitId ? String(args.unitId) : undefined,
          },
          'agent',
          ctx.agentRunId,
        );
        const verifiedState = await this.verifyOrderDatabaseState(ctx.orgId, orderId);
        return { output: res, verifiedState };
      }

      if (toolName === 'update_order_schedule') {
        const orderId = String(args.orderId ?? '');
        const res = await this.orders.update(
          ctx.orgId,
          orderId,
          ctx.userId,
          {
            expectedDeliveryDate: args.expectedDeliveryDate ? String(args.expectedDeliveryDate) : undefined,
            priority: args.priority ? (String(args.priority) as any) : undefined,
            status: args.status ? (String(args.status) as any) : undefined,
            notes: args.notes ? String(args.notes) : undefined,
            reason: args.reason ? String(args.reason) : 'Approved AI production recovery schedule adjustment',
          },
          'agent',
          ctx.agentRunId,
        );
        const verifiedState = await this.verifyOrderDatabaseState(ctx.orgId, orderId);
        return { output: res, verifiedState };
      }

      if (toolName === 'record_payment_transaction') {
        const invoiceId = String(args.invoiceId ?? '');
        const res = await this.finance.recordPayment(
          ctx.orgId,
          ctx.userId,
          {
            invoiceId,
            paymentReference: String(args.paymentReference ?? ''),
            amount: Number(args.amount ?? 0),
            currency: args.currency ? String(args.currency) : undefined,
            paymentMethod: args.paymentMethod ? (String(args.paymentMethod) as any) : 'bank_transfer',
            idempotencyKey,
            notes: args.notes ? String(args.notes) : 'Recorded via approved AI finance action',
          },
          'agent',
          ctx.agentRunId,
        );
        const invRows = await this.finance.listInvoices(ctx.orgId);
        const verifiedInvoice = invRows.find((i: any) => i.id === invoiceId) ?? null;
        return {
          output: res,
          verifiedState: {
            verifiedAt: new Date().toISOString(),
            invoice: verifiedInvoice,
          },
        };
      }

      if (toolName === 'draft_supplier_expedite') {
        const orderId = String(args.orderId ?? '');
        const receiptNumber = String(args.receiptNumber ?? '');
        const supplierName = String(args.supplierName ?? 'Unknown supplier');
        const supplierContact = args.supplierContact ? String(args.supplierContact) : null;
        const requestedDate = args.requestedDate ? String(args.requestedDate) : null;
        const message = String(args.message ?? '');

        const auditDetails = {
          orderId,
          receiptNumber,
          supplierName,
          supplierContact,
          requestedDate,
          message,
          externalGatewayConfigured: false,
          deliveryChannel: 'manual_outbox_recorded',
        };
        await this.audit.log(ctx.orgId, {
          actorType: 'agent',
          actorUserId: ctx.userId,
          agentRunId: ctx.agentRunId,
          action: 'supplier.expedite_recorded',
          resourceType: 'material_receipt',
          resourceId: String(args.receiptId ?? receiptNumber),
          status: 'success',
          details: auditDetails,
        });
        const verifiedState = orderId ? await this.verifyOrderDatabaseState(ctx.orgId, orderId) : null;
        return {
          output: {
            recorded: true,
            externalEmailSent: false,
            note: 'External supplier messaging gateway is not configured; expedite request recorded in audit trail for procurement follow-up.',
            ...auditDetails,
          },
          verifiedState,
        };
      }

      throw new BadRequestException(`Unsupported action '${toolName}'`);
    });

    const latestVerify = await this.db.tenant<{ verified_state: Record<string, unknown> | null }>(
      ctx.orgId,
      `SELECT verified_state FROM agent_tool_executions
       WHERE organization_id = $1 AND idempotency_key = $2 AND status = 'succeeded'`,
      [ctx.orgId, idempotencyKey],
    );

    return {
      result: output,
      verifiedState: latestVerify[0]?.verified_state ?? null,
    };
  }

  async createOmegaToolsForRun(ctx: AgentRunContext): Promise<ToolDefinition[]> {
    const om = await loadOmega();
    const self = this;
    const boundedCtx: AgentRunContext = {
      ...ctx,
      toolCallCounter: ctx.toolCallCounter ?? { count: 0 },
    };
    ctx = boundedCtx;

    const getDailyBusinessSummary = om.tool({
      name: 'get_daily_business_summary',
      description:
        "Retrieve today's (or specified YYYY-MM-DD in Asia/Kolkata timezone) business metrics from PostgreSQL: orders created count, priced order value, issued invoices, completed payment collections, outstanding balance, delayed order counts, and QC pass/rework counts. Never infers collected revenue from order totals.",
      inputSchema: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Optional YYYY-MM-DD date in Asia/Kolkata' },
        },
        additionalProperties: false,
      },
      annotations: { readOnly: true, risk: 'low', approval: { mode: 'never' } },
      execute: async (input) => {
        return self.logToolExecution(ctx, 'get_daily_business_summary', input, null, async () => {
          const perms = await self.getPermissionsSet(ctx.orgId, ctx.userId);
          const targetDate = typeof input.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : undefined;
          const summary = await self.finance.getDailyBusinessSummary(ctx.orgId, targetDate, {
            canReadOrders: perms.has('orders.read'),
            canReadFinance: perms.has('finance.read'),
            canReadQuality: perms.has('quality.read'),
          });
          return { output: summary };
        });
      },
    });

    const getOrderDetails = om.tool({
      name: 'get_order_details',
      description:
        'Retrieve full order details, items, status history, batches, stage instances, material allocations, and QC checks by orderNumber or orderId. If neither uniquely matches, returns matching candidates.',
      inputSchema: {
        type: 'object',
        properties: {
          orderNumber: { type: 'string' },
          orderId: { type: 'string' },
          search: { type: 'string' },
        },
        additionalProperties: false,
      },
      annotations: { readOnly: true, risk: 'low', approval: { mode: 'never' } },
      execute: async (input) => {
        return self.logToolExecution(ctx, 'get_order_details', input, null, async () => {
          await self.assertUserHasPermission(ctx.orgId, ctx.userId, 'orders.read');
          const orderId = typeof input.orderId === 'string' && input.orderId.trim() ? input.orderId.trim() : undefined;
          const orderNumber =
            typeof input.orderNumber === 'string' && input.orderNumber.trim() ? input.orderNumber.trim() : undefined;

          if (orderId) {
            try {
              const bundle = await self.orders.getById(ctx.orgId, orderId);
              return { output: { found: true, bundle } };
            } catch {
              return { output: { found: false, searchedBy: 'orderId', value: orderId, candidates: [] } };
            }
          }

          if (orderNumber) {
            const bundle = await self.orders.findByOrderNumber(ctx.orgId, orderNumber);
            if (bundle) return { output: { found: true, bundle } };
          }

          const candidates = await self.orders.list(ctx.orgId, {
            search: typeof input.search === 'string' ? input.search : orderNumber,
            page: 1,
            pageSize: 10,
          });
          return {
            output: {
              found: false,
              ambiguous: candidates.items.length !== 1,
              candidates: candidates.items.map((o: any) => ({
                id: o.id,
                order_number: o.order_number,
                buyer_name: o.buyer_name,
                status: o.status,
                expected_delivery_date: o.expected_delivery_date,
                quantity: o.quantity,
              })),
            },
          };
        });
      },
    });

    const getDelayedOrders = om.tool({
      name: 'get_delayed_orders',
      description: 'List all delayed or overdue orders and orders at risk of missing delivery dates in this organization.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnly: true, risk: 'low', approval: { mode: 'never' } },
      execute: async (input) => {
        return self.logToolExecution(ctx, 'get_delayed_orders', input, null, async () => {
          await self.assertUserHasPermission(ctx.orgId, ctx.userId, 'orders.read');
          const delayedOrders = await self.orders.list(ctx.orgId, { delayedOnly: true, page: 1, pageSize: 50 });
          const allActive = await self.orders.list(ctx.orgId, { page: 1, pageSize: 50 });
          const todayIst = (
            await self.db.one<{ d: string }>(`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS d`)
          )?.d;
          const delayedStages = await self.production.listDelayedStages(ctx.orgId);
          const atRisk = allActive.items.filter((o: any) => {
            if (['dispatched', 'cancelled', 'delayed'].includes(o.status)) return false;
            if (['material_pending', 'qc_hold'].includes(o.status)) return true;
            if (!o.expected_delivery_date || !todayIst) return false;
            const due = String(o.expected_delivery_date).slice(0, 10);
            const diffDays = Math.ceil((Date.parse(due) - Date.parse(todayIst)) / 86_400_000);
            return diffDays <= 3;
          });
          return {
            output: {
              reportingDateIst: todayIst,
              timezone: 'Asia/Kolkata',
              source: 'postgresql_rls',
              delayedOrders: delayedOrders.items,
              atRiskOrders: atRisk,
              delayedStages,
            },
          };
        });
      },
    });

    const getProductionStatus = om.tool({
      name: 'get_production_status',
      description:
        'Retrieve stage-by-stage production quantities (planned, completed, rejected, rework, pending), stage dependencies, department capacity, and delayed/stalled stage alerts.',
      inputSchema: {
        type: 'object',
        properties: {
          orderId: { type: 'string' },
        },
        required: ['orderId'],
        additionalProperties: false,
      },
      annotations: { readOnly: true, risk: 'low', approval: { mode: 'never' } },
      execute: async (input) => {
        return self.logToolExecution(ctx, 'get_production_status', input, null, async () => {
          await self.assertUserHasPermission(ctx.orgId, ctx.userId, 'production.read');
          const orderId = String(input.orderId);
          const bundle = await self.orders.getById(ctx.orgId, orderId);
          const delayed = await self.production.listDelayedStages(ctx.orgId);
          const dependencies = await self.db.tenant(
            ctx.orgId,
            `SELECT sd.*, src.name AS stage_name, dep.name AS depends_on_stage_name
             FROM stage_dependencies sd
             JOIN production_workflow_stages src ON src.organization_id = sd.organization_id AND src.id = sd.stage_id
             JOIN production_workflow_stages dep ON dep.organization_id = sd.organization_id AND dep.id = sd.depends_on_stage_id
             WHERE src.workflow_id = $1`,
            [bundle.order.workflow_id ?? '00000000-0000-0000-0000-000000000000'],
          );
          const assignments = await self.db.tenant(
            ctx.orgId,
            `SELECT pa.*, psi.stage_name, d.name AS department_name, d.code AS department_code
             FROM production_assignments pa
             JOIN production_stage_instances psi ON psi.organization_id = pa.organization_id AND psi.id = pa.stage_instance_id
             JOIN production_batches pb ON pb.organization_id = psi.organization_id AND pb.id = psi.batch_id
             JOIN departments d ON d.organization_id = pa.organization_id AND d.id = pa.department_id
             WHERE pb.order_id = $1
             ORDER BY pa.created_at DESC`,
            [orderId],
          );
          const updates = await self.db.tenant(
            ctx.orgId,
            `SELECT pu.*, psi.stage_name
             FROM production_updates pu
             JOIN production_stage_instances psi ON psi.organization_id = pu.organization_id AND psi.id = pu.stage_instance_id
             JOIN production_batches pb ON pb.organization_id = pu.organization_id AND pb.id = pu.batch_id
             WHERE pb.order_id = $1
             ORDER BY pu.created_at DESC LIMIT 20`,
            [orderId],
          );

          const stageInstances = bundle.stageInstances.map((s: any) => ({
            ...s,
            pending_quantity: Math.max(
              0,
              Number(s.planned_quantity) - Number(s.completed_quantity) - Number(s.rejected_quantity),
            ),
          }));

          return {
            output: {
              orderId,
              orderNumber: bundle.order.order_number,
              batches: bundle.batches,
              stageInstances,
              delayedForOrder: delayed.filter((d: any) => d.order_id === orderId),
              dependencies,
              assignments,
              recentUpdates: updates,
            },
          };
        });
      },
    });

    const getStagePerformance = om.tool({
      name: 'get_stage_performance',
      description:
        'Aggregate delay counts, SLA breaches, rework quantities, and pending quantities grouped by production stage across active batches.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnly: true, risk: 'low', approval: { mode: 'never' } },
      execute: async (input) => {
        return self.logToolExecution(ctx, 'get_stage_performance', input, null, async () => {
          await self.assertUserHasPermission(ctx.orgId, ctx.userId, 'production.read');
          const stages = await self.db.tenant(
            ctx.orgId,
            `SELECT psi.stage_name,
                    count(*)::int AS total_instances,
                    count(*) FILTER (WHERE psi.status = 'delayed' OR (psi.planned_end_at IS NOT NULL AND psi.planned_end_at < now() AND psi.status NOT IN ('completed', 'skipped')))::int AS delayed_count,
                    count(*) FILTER (WHERE psi.status = 'rework')::int AS rework_count,
                    count(*) FILTER (WHERE psi.status = 'completed')::int AS completed_count,
                    COALESCE(sum(GREATEST(0, psi.planned_quantity - psi.completed_quantity - psi.rejected_quantity)) FILTER (WHERE psi.status NOT IN ('completed', 'skipped')), 0)::int AS total_pending_quantity,
                    COALESCE(sum(psi.rework_quantity), 0)::int AS total_rework_quantity,
                    COALESCE(sum(psi.rejected_quantity), 0)::int AS total_rejected_quantity
             FROM production_stage_instances psi
             GROUP BY psi.stage_name
             ORDER BY delayed_count DESC, rework_count DESC, total_pending_quantity DESC`,
          );
          return {
            output: {
              source: 'postgresql_rls',
              generatedAt: new Date().toISOString(),
              stages,
            },
          };
        });
      },
    });

    const getMaterialShortages = om.tool({
      name: 'get_material_shortages',
      description:
        'Retrieve material allocations, exact available/reserved quantities, shortages, and pending supplier receipts for an order or across the organization.',
      inputSchema: {
        type: 'object',
        properties: {
          orderId: { type: 'string' },
        },
        additionalProperties: false,
      },
      annotations: { readOnly: true, risk: 'low', approval: { mode: 'never' } },
      execute: async (input) => {
        return self.logToolExecution(ctx, 'get_material_shortages', input, null, async () => {
          await self.assertUserHasPermission(ctx.orgId, ctx.userId, 'inventory.read');
          const orderId = typeof input.orderId === 'string' && input.orderId.trim() ? input.orderId.trim() : undefined;
          const allocations = await self.inventory.listAllocations(ctx.orgId, orderId);
          const shortages = await self.inventory.listShortages(ctx.orgId);
          const receipts = await self.inventory.listReceipts(ctx.orgId);
          const stock = await self.inventory.listStock(ctx.orgId);
          return {
            output: {
              orderAllocations: allocations,
              shortages: orderId ? shortages.filter((s: any) => s.order_id === orderId) : shortages,
              receipts,
              stock,
            },
          };
        });
      },
    });

    const getInventorySummary = om.tool({
      name: 'get_inventory_summary',
      description:
        'Query current warehouse available/reserved stock, required allocations, open shortages, and receipts, optionally filtered by material name or SKU (e.g. "cotton", "denim", "zipper").',
      inputSchema: {
        type: 'object',
        properties: {
          materialQuery: { type: 'string', description: 'Optional keyword filter matching material name, SKU, or category' },
        },
        additionalProperties: false,
      },
      annotations: { readOnly: true, risk: 'low', approval: { mode: 'never' } },
      execute: async (input) => {
        return self.logToolExecution(ctx, 'get_inventory_summary', input, null, async () => {
          await self.assertUserHasPermission(ctx.orgId, ctx.userId, 'inventory.read');
          const q = typeof input.materialQuery === 'string' ? input.materialQuery.trim().toLowerCase() : '';
          const stockAll = await self.inventory.listStock(ctx.orgId);
          const shortagesAll = await self.inventory.listShortages(ctx.orgId);
          const receiptsAll = await self.inventory.listReceipts(ctx.orgId);

          const filterFn = (row: any) =>
            !q ||
            String(row.name ?? row.material_name ?? '').toLowerCase().includes(q) ||
            String(row.sku ?? '').toLowerCase().includes(q) ||
            String(row.category ?? '').toLowerCase().includes(q);

          return {
            output: {
              source: 'postgresql_rls',
              generatedAt: new Date().toISOString(),
              query: q || null,
              materials: stockAll.filter(filterFn),
              shortages: shortagesAll.filter(filterFn),
              receipts: receiptsAll.filter(filterFn),
            },
          };
        });
      },
    });

    const getQualitySummary = om.tool({
      name: 'get_quality_summary',
      description:
        'Summarize quality inspection checks for today (Asia/Kolkata) and overall open rework/rejected QC issues and defects.',
      inputSchema: {
        type: 'object',
        properties: {
          orderId: { type: 'string' },
          date: { type: 'string', description: 'Optional YYYY-MM-DD in Asia/Kolkata' },
        },
        additionalProperties: false,
      },
      annotations: { readOnly: true, risk: 'low', approval: { mode: 'never' } },
      execute: async (input) => {
        return self.logToolExecution(ctx, 'get_quality_summary', input, null, async () => {
          await self.assertUserHasPermission(ctx.orgId, ctx.userId, 'quality.read');
          const all = await self.quality.list(ctx.orgId);
          const orderId = typeof input.orderId === 'string' && input.orderId.trim() ? input.orderId.trim() : undefined;
          const checks = orderId ? all.filter((q: any) => q.order_id === orderId) : all;
          const targetDate = typeof input.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : undefined;
          const summary = await self.finance.getDailyBusinessSummary(ctx.orgId, targetDate, {
            canReadOrders: false,
            canReadFinance: false,
            canReadQuality: true,
          });
          return {
            output: {
              reportingDateIst: summary.reportingDateIst,
              timezone: 'Asia/Kolkata',
              source: 'postgresql_rls',
              todayQualityStats: summary.quality,
              qualityChecks: checks,
            },
          };
        });
      },
    });

    const getQualityIssues = om.tool({
      name: 'get_quality_issues',
      description: 'Retrieve quality inspection records, passed/rejected/rework counts, and defect details.',
      inputSchema: {
        type: 'object',
        properties: {
          orderId: { type: 'string' },
        },
        additionalProperties: false,
      },
      annotations: { readOnly: true, risk: 'low', approval: { mode: 'never' } },
      execute: async (input) => {
        return self.logToolExecution(ctx, 'get_quality_issues', input, null, async () => {
          await self.assertUserHasPermission(ctx.orgId, ctx.userId, 'quality.read');
          const all = await self.quality.list(ctx.orgId);
          const orderId = typeof input.orderId === 'string' && input.orderId.trim() ? input.orderId.trim() : undefined;
          return {
            output: {
              qualityChecks: orderId ? all.filter((q: any) => q.order_id === orderId) : all,
            },
          };
        });
      },
    });

    const searchManufacturingKnowledge = om.tool({
      name: 'search_manufacturing_knowledge',
      description:
        'Search organization-scoped manufacturing SOPs, cutting/stitching/overlock/packing guidelines, and recovery playbooks stored in Qdrant. Retrieved documents provide procedural guidance only and never prove live inventory, payment, or order state.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          category: { type: 'string' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      annotations: { readOnly: true, risk: 'low', approval: { mode: 'never' } },
      execute: async (input) => {
        return self.logToolExecution(ctx, 'search_manufacturing_knowledge', input, null, async () => {
          if (!self.db.getSchemaCapabilities().hasKnowledgeRegistry) {
            return {
              output: {
                configured: false,
                results: [],
                note: 'Knowledge registry (migration 0004_financial_and_knowledge) not yet applied; SOP retrieval skipped.',
              },
            };
          }
          await self.assertUserHasPermission(ctx.orgId, ctx.userId, 'knowledge.read');
          const res = await self.knowledge.searchSop(ctx.orgId, {
            query: String(input.query ?? ''),
            category: typeof input.category === 'string' ? (input.category as any) : undefined,
            limit: 4,
          });
          return {
            output: {
              ...res,
              proceduralOnlyWarning: 'SOP passages reflect documented procedures only, never current stock, order, or payment records.',
            },
          };
        });
      },
    });

    const listDepartments = om.tool({
      name: 'list_departments',
      description: 'List manufacturing departments, codes, and configured daily capacities.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnly: true, risk: 'low', approval: { mode: 'never' } },
      execute: async () => {
        return self.logToolExecution(ctx, 'list_departments', {}, null, async () => {
          await self.assertUserHasPermission(ctx.orgId, ctx.userId, 'workflows.read');
          const departments = await self.db.tenant(ctx.orgId, `SELECT * FROM departments ORDER BY name ASC`);
          return { output: { departments } };
        });
      },
    });

    const verifyOrderState = om.tool({
      name: 'verify_order_state',
      description: 'Re-read live database records for an order to verify state after mutations.',
      inputSchema: {
        type: 'object',
        properties: { orderId: { type: 'string' } },
        required: ['orderId'],
        additionalProperties: false,
      },
      annotations: { readOnly: true, risk: 'low', approval: { mode: 'never' } },
      execute: async (input) => {
        return self.logToolExecution(ctx, 'verify_order_state', input, null, async () => {
          await self.assertUserHasPermission(ctx.orgId, ctx.userId, 'orders.read');
          const state = await self.verifyOrderDatabaseState(ctx.orgId, String(input.orderId));
          return { output: state, verifiedState: state };
        });
      },
    });

    const sensitiveStub = (name: string, description: string, properties: Record<string, any>) =>
      om.tool({
        name,
        description,
        inputSchema: { type: 'object', properties, additionalProperties: true },
        mutating: true,
        annotations: {
          readOnly: false,
          risk: 'high',
          approval: { mode: 'always', reason: `Manager approval required before running ${name}` },
        },
        execute: async (input) => {
          const idempotencyKey =
            typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim()
              ? input.idempotencyKey.trim()
              : `${ctx.agentRunId}:${name}`;
          const { result } = await self.executeSensitiveTool(ctx, name, input, idempotencyKey);
          return result;
        },
      });

    return [
      getDailyBusinessSummary as ToolDefinition,
      getOrderDetails as ToolDefinition,
      getDelayedOrders as ToolDefinition,
      getProductionStatus as ToolDefinition,
      getStagePerformance as ToolDefinition,
      getMaterialShortages as ToolDefinition,
      getInventorySummary as ToolDefinition,
      getQualitySummary as ToolDefinition,
      getQualityIssues as ToolDefinition,
      searchManufacturingKnowledge as ToolDefinition,
      listDepartments as ToolDefinition,
      verifyOrderState as ToolDefinition,
      sensitiveStub('reassign_production_stage', 'Assign/reassign stage capacity to a department/shift (requires approval).', {
        stageInstanceId: { type: 'string' },
        departmentId: { type: 'string' },
        assignedQuantity: { type: 'integer' },
        shiftName: { type: 'string' },
        notes: { type: 'string' },
      }) as ToolDefinition,
      sensitiveStub('update_stage_progress', 'Record stage progress or status update (requires approval).', {
        stageInstanceId: { type: 'string' },
        status: { type: 'string' },
        notes: { type: 'string' },
      }) as ToolDefinition,
      sensitiveStub('reallocate_material', 'Reserve available stock for an order (requires approval).', {
        orderId: { type: 'string' },
        materialId: { type: 'string' },
        requiredQuantity: { type: 'number' },
      }) as ToolDefinition,
      sensitiveStub('update_order_schedule', 'Update delivery date, priority, or status on an order (requires approval).', {
        orderId: { type: 'string' },
        expectedDeliveryDate: { type: 'string' },
        priority: { type: 'string' },
        status: { type: 'string' },
        reason: { type: 'string' },
      }) as ToolDefinition,
      sensitiveStub('draft_supplier_expedite', 'Record a supplier expedite outreach for delayed incoming receipts (requires approval).', {
        orderId: { type: 'string' },
        receiptNumber: { type: 'string' },
        supplierName: { type: 'string' },
        message: { type: 'string' },
      }) as ToolDefinition,
      sensitiveStub('record_payment_transaction', 'Record a customer invoice payment transaction in financial ledger (requires finance.manage approval).', {
        invoiceId: { type: 'string' },
        paymentReference: { type: 'string' },
        amount: { type: 'number' },
        paymentMethod: { type: 'string' },
      }) as ToolDefinition,
    ];
  }
}
