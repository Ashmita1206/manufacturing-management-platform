import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { DatabaseService } from '../database/database.service';
import { CreateOrderDto, UpdateOrderDto } from './orders.dto';

@Injectable()
export class OrdersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async list(
    orgId: string,
    opts: { status?: string; search?: string; delayedOnly?: boolean; page?: number; pageSize?: number },
  ) {
    const page = Math.max(opts.page ?? 1, 1);
    const pageSize = Math.min(Math.max(opts.pageSize ?? 20, 1), 100);
    const offset = (page - 1) * pageSize;

    const conditions: string[] = [];
    const args: unknown[] = [];

    if (opts.status) {
      args.push(opts.status);
      conditions.push(`o.status = $${args.length}`);
    }
    if (opts.search?.trim()) {
      args.push(`%${opts.search.trim()}%`);
      conditions.push(`(o.order_number ILIKE $${args.length} OR o.buyer_name ILIKE $${args.length} OR o.product_description ILIKE $${args.length})`);
    }
    if (opts.delayedOnly) {
      conditions.push(
        `(o.status = 'delayed' OR (o.expected_delivery_date IS NOT NULL AND o.expected_delivery_date < CURRENT_DATE AND o.status NOT IN ('dispatched', 'cancelled')))`,
      );
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limitIdx = args.length + 1;
    const offsetIdx = args.length + 2;

    return this.db.withTenantTx(orgId, async (client) => {
      const totalRow = (
        await client.query<{ count: string }>(`SELECT count(*) FROM orders o ${whereClause}`, args)
      ).rows[0];

      const rows = (
        await client.query(
          `SELECT o.*,
                  pw.name AS workflow_name,
                  mu.name AS unit_name,
                  (SELECT json_agg(
                     json_build_object(
                       'id', pb.id,
                       'batch_number', pb.batch_number,
                       'status', pb.status,
                       'planned_quantity', pb.planned_quantity,
                       'completed_quantity', pb.completed_quantity,
                       'rejected_quantity', pb.rejected_quantity
                     ) ORDER BY pb.created_at
                   )
                   FROM production_batches pb
                   WHERE pb.organization_id = o.organization_id AND pb.order_id = o.id) AS batches,
                  COALESCE((SELECT sum(ma.shortage_quantity)
                            FROM material_allocations ma
                            WHERE ma.organization_id = o.organization_id AND ma.order_id = o.id), 0)::numeric AS total_shortage_quantity
           FROM orders o
           LEFT JOIN production_workflows pw ON pw.organization_id = o.organization_id AND pw.id = o.workflow_id
           LEFT JOIN manufacturing_units mu ON mu.organization_id = o.organization_id AND mu.id = o.unit_id
           ${whereClause}
           ORDER BY o.expected_delivery_date ASC NULLS LAST, o.created_at DESC
           LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
          [...args, pageSize, offset],
        )
      ).rows;

      return {
        items: rows,
        total: Number(totalRow?.count ?? 0),
        page,
        pageSize,
      };
    });
  }

  async getById(orgId: string, orderId: string) {
    return this.db.withTenantTx(orgId, async (client) => {
      const order = (
        await client.query(
          `SELECT o.*, pw.name AS workflow_name, mu.name AS unit_name
           FROM orders o
           LEFT JOIN production_workflows pw ON pw.organization_id = o.organization_id AND pw.id = o.workflow_id
           LEFT JOIN manufacturing_units mu ON mu.organization_id = o.organization_id AND mu.id = o.unit_id
           WHERE o.organization_id = $1 AND o.id = $2`,
          [orgId, orderId],
        )
      ).rows[0];
      if (!order) throw new NotFoundException('Order not found');

      const items = (
        await client.query(
          `SELECT * FROM order_items WHERE organization_id = $1 AND order_id = $2 ORDER BY created_at ASC`,
          [orgId, orderId],
        )
      ).rows;

      const history = (
        await client.query(
          `SELECT * FROM order_status_history WHERE organization_id = $1 AND order_id = $2 ORDER BY created_at DESC`,
          [orgId, orderId],
        )
      ).rows;

      const allocations = (
        await client.query(
          `SELECT ma.*, m.sku, m.name AS material_name, m.unit_of_measurement,
                  m.default_supplier_name, m.default_supplier_contact, m.lead_time_days,
                  ii.available_quantity AS inventory_available_quantity, ii.reserved_quantity AS inventory_reserved_quantity
           FROM material_allocations ma
           JOIN materials m ON m.organization_id = ma.organization_id AND m.id = ma.material_id
           LEFT JOIN inventory_items ii ON ii.organization_id = ma.organization_id AND ii.id = ma.inventory_item_id
           WHERE ma.organization_id = $1 AND ma.order_id = $2
           ORDER BY m.name ASC`,
          [orgId, orderId],
        )
      ).rows;

      const batches = (
        await client.query(
          `SELECT * FROM production_batches WHERE organization_id = $1 AND order_id = $2 ORDER BY created_at ASC`,
          [orgId, orderId],
        )
      ).rows;

      const stages = batches.length
        ? (
            await client.query(
              `SELECT psi.*, d.name AS department_name, d.code AS department_code, d.daily_capacity_units,
                      pws.needs_qc, pws.required, pws.sla_hours
               FROM production_stage_instances psi
               JOIN production_workflow_stages pws
                 ON pws.organization_id = psi.organization_id AND pws.id = psi.workflow_stage_id
               LEFT JOIN departments d
                 ON d.organization_id = psi.organization_id AND d.id = psi.department_id
               WHERE psi.organization_id = $1 AND psi.batch_id = ANY($2::uuid[])
               ORDER BY psi.batch_id, psi.position ASC`,
              [orgId, batches.map((b) => b.id)],
            )
          ).rows
        : [];

      const qualityChecks = batches.length
        ? (
            await client.query(
              `SELECT qc.*,
                      COALESCE((SELECT json_agg(qd ORDER BY qd.created_at)
                                FROM quality_defects qd
                                WHERE qd.organization_id = qc.organization_id AND qd.quality_check_id = qc.id), '[]') AS defects
               FROM quality_checks qc
               WHERE qc.organization_id = $1 AND qc.batch_id = ANY($2::uuid[])
               ORDER BY qc.checked_at DESC`,
              [orgId, batches.map((b) => b.id)],
            )
          ).rows
        : [];

      return {
        order,
        items,
        statusHistory: history,
        materialAllocations: allocations,
        batches,
        stageInstances: stages,
        qualityChecks,
      };
    });
  }

  async findByOrderNumber(orgId: string, orderNumber: string) {
    const row = (
      await this.db.tenant<{ id: string }>(
        orgId,
        `SELECT id FROM orders WHERE organization_id = $1 AND upper(order_number) = upper($2)`,
        [orgId, orderNumber.trim()],
      )
    )[0];
    if (!row) return null;
    return this.getById(orgId, row.id);
  }

  async create(orgId: string, userId: string, b: CreateOrderDto) {
    const hasFinanceCols = this.db.getSchemaCapabilities().hasFinancialLedger;
    return this.db.withTenantTx(orgId, async (client) => {
      const order = (
        await client.query(
          hasFinanceCols
            ? `INSERT INTO orders (
                 organization_id, order_number, buyer_name, buyer_reference,
                 order_date, expected_delivery_date, product_description,
                 quantity, priority, status, workflow_id, unit_id, notes, currency, total_amount
               ) VALUES ($1, $2, $3, $4, COALESCE($5::date, CURRENT_DATE), $6::date, $7, $8, $9, 'received', $10, $11, $12, $13, $14)
               RETURNING *`
            : `INSERT INTO orders (
                 organization_id, order_number, buyer_name, buyer_reference,
                 order_date, expected_delivery_date, product_description,
                 quantity, priority, status, workflow_id, unit_id, notes
               ) VALUES ($1, $2, $3, $4, COALESCE($5::date, CURRENT_DATE), $6::date, $7, $8, $9, 'received', $10, $11, $12)
               RETURNING *`,
          hasFinanceCols
            ? [
                orgId,
                b.orderNumber.trim().toUpperCase(),
                b.buyerName.trim(),
                b.buyerReference?.trim() ?? null,
                b.orderDate ?? null,
                b.expectedDeliveryDate ?? null,
                b.productDescription.trim(),
                b.quantity,
                b.priority ?? 'normal',
                b.workflowId ?? null,
                b.unitId ?? null,
                b.notes?.trim() ?? null,
                b.currency?.trim().toUpperCase() || 'INR',
                b.totalAmount !== undefined ? b.totalAmount : null,
              ]
            : [
                orgId,
                b.orderNumber.trim().toUpperCase(),
                b.buyerName.trim(),
                b.buyerReference?.trim() ?? null,
                b.orderDate ?? null,
                b.expectedDeliveryDate ?? null,
                b.productDescription.trim(),
                b.quantity,
                b.priority ?? 'normal',
                b.workflowId ?? null,
                b.unitId ?? null,
                b.notes?.trim() ?? null,
              ],
        )
      ).rows[0];

      await client.query(
        `INSERT INTO order_status_history (
           organization_id, order_id, previous_status, new_status, changed_by_user_id, reason, source
         ) VALUES ($1, $2, NULL, 'received', $3, 'Order created', 'user')`,
        [orgId, order.id, userId],
      );

      const insertedItems = [];
      if (b.items?.length) {
        for (const item of b.items) {
          const row = (
            await client.query(
              `INSERT INTO order_items (
                 organization_id, order_id, sku, style_name, size, color, quantity, unit_of_measurement, notes
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
               RETURNING *`,
              [
                orgId,
                order.id,
                item.sku.trim(),
                item.styleName.trim(),
                item.size?.trim() ?? null,
                item.color?.trim() ?? null,
                item.quantity,
                item.unitOfMeasurement?.trim() || 'pcs',
                item.notes?.trim() ?? null,
              ],
            )
          ).rows[0];
          insertedItems.push(row);
        }
      }

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: userId,
        action: 'order.created',
        resourceType: 'order',
        resourceId: order.id,
        status: 'success',
        details: { orderNumber: order.order_number, quantity: order.quantity },
      });

      return { order, items: insertedItems };
    });
  }

  async update(
    orgId: string,
    orderId: string,
    userId: string,
    b: UpdateOrderDto,
    source: 'user' | 'agent' = 'user',
    agentRunId?: string,
  ) {
    return this.db.withTenantTx(orgId, async (client) => {
      const existing = (
        await client.query(`SELECT * FROM orders WHERE organization_id = $1 AND id = $2 FOR UPDATE`, [
          orgId,
          orderId,
        ])
      ).rows[0];
      if (!existing) throw new NotFoundException('Order not found');

      if (b.status === 'ready_for_dispatch' || b.status === 'dispatched') {
        const incomplete = (
          await client.query<{ cnt: string }>(
            `SELECT count(*) AS cnt
             FROM production_stage_instances psi
             JOIN production_batches pb ON pb.organization_id = psi.organization_id AND pb.id = psi.batch_id
             JOIN production_workflow_stages pws ON pws.organization_id = psi.organization_id AND pws.id = psi.workflow_stage_id
             WHERE psi.organization_id = $1 AND pb.order_id = $2
               AND pws.required = true
               AND psi.status NOT IN ('completed', 'skipped')`,
            [orgId, orderId],
          )
        ).rows[0];
        if (Number(incomplete?.cnt ?? 0) > 0) {
          throw new BadRequestException('Cannot mark order ready/dispatched while required production stages are incomplete');
        }
      }

      const hasFinanceCols = this.db.getSchemaCapabilities().hasFinancialLedger;
      const updated = (
        await client.query(
          hasFinanceCols
            ? `UPDATE orders
               SET expected_delivery_date = COALESCE($3::date, expected_delivery_date),
                   priority = COALESCE($4, priority),
                   status = COALESCE($5, status),
                   notes = COALESCE($6, notes),
                   currency = COALESCE($7, currency),
                   total_amount = COALESCE($8, total_amount),
                   updated_at = now()
               WHERE organization_id = $1 AND id = $2
               RETURNING *`
            : `UPDATE orders
               SET expected_delivery_date = COALESCE($3::date, expected_delivery_date),
                   priority = COALESCE($4, priority),
                   status = COALESCE($5, status),
                   notes = COALESCE($6, notes),
                   updated_at = now()
               WHERE organization_id = $1 AND id = $2
               RETURNING *`,
          hasFinanceCols
            ? [
                orgId,
                orderId,
                b.expectedDeliveryDate ?? null,
                b.priority ?? null,
                b.status ?? null,
                b.notes?.trim() ?? null,
                b.currency?.trim().toUpperCase() ?? null,
                b.totalAmount !== undefined ? b.totalAmount : null,
              ]
            : [
                orgId,
                orderId,
                b.expectedDeliveryDate ?? null,
                b.priority ?? null,
                b.status ?? null,
                b.notes?.trim() ?? null,
              ],
        )
      ).rows[0];

      if (b.status && b.status !== existing.status) {
        await client.query(
          `INSERT INTO order_status_history (
             organization_id, order_id, previous_status, new_status, changed_by_user_id, reason, source
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [orgId, orderId, existing.status, b.status, userId, b.reason?.trim() ?? 'Status updated', source],
        );
      }

      await this.audit.logInTx(client, orgId, {
        actorType: source,
        actorUserId: userId,
        agentRunId: agentRunId ?? null,
        action: 'order.updated',
        resourceType: 'order',
        resourceId: orderId,
        status: 'success',
        details: { previousStatus: existing.status, updates: b },
      });

      return updated;
    });
  }

  async getStatusHistory(orgId: string, orderId: string) {
    const order = (
      await this.db.tenant(orgId, `SELECT id FROM orders WHERE organization_id = $1 AND id = $2`, [orgId, orderId])
    )[0];
    if (!order) throw new NotFoundException('Order not found');
    return this.db.tenant(
      orgId,
      `SELECT * FROM order_status_history WHERE organization_id = $1 AND order_id = $2 ORDER BY created_at DESC`,
      [orgId, orderId],
    );
  }
}
