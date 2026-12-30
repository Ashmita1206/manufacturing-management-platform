import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { DatabaseService } from '../database/database.service';
import { AllocateMaterialDto, CreateMaterialDto, RecordReceiptDto } from './inventory.dto';

@Injectable()
export class InventoryService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async createMaterial(orgId: string, userId: string, b: CreateMaterialDto) {
    return this.db.withTenantTx(orgId, async (client) => {
      const material = (
        await client.query(
          `INSERT INTO materials (
             organization_id, sku, name, category, unit_of_measurement,
             reorder_level, default_supplier_name, default_supplier_contact, lead_time_days
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING *`,
          [
            orgId,
            b.sku.trim().toUpperCase(),
            b.name.trim(),
            b.category?.trim() || 'raw_material',
            b.unitOfMeasurement?.trim() || 'meters',
            b.reorderLevel ?? 0,
            b.defaultSupplierName?.trim() ?? null,
            b.defaultSupplierContact?.trim() ?? null,
            b.leadTimeDays ?? null,
          ],
        )
      ).rows[0];

      const initialQty = b.initialAvailableQuantity ?? 0;
      const item = (
        await client.query(
          `INSERT INTO inventory_items (organization_id, material_id, unit_id, available_quantity, reorder_level)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING *`,
          [orgId, material.id, b.unitId ?? null, initialQty, b.reorderLevel ?? 0],
        )
      ).rows[0];

      if (initialQty > 0) {
        await client.query(
          `INSERT INTO inventory_movements (
             organization_id, material_id, inventory_item_id, movement_type, quantity_delta, reference_note, created_by_user_id
           ) VALUES ($1, $2, $3, 'adjustment', $4, 'Initial stock balance', $5)`,
          [orgId, material.id, item.id, initialQty, userId],
        );
      }

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: userId,
        action: 'material.created',
        resourceType: 'material',
        resourceId: material.id,
        status: 'success',
        details: { sku: material.sku, initialAvailableQuantity: initialQty },
      });

      return { material, inventoryItem: item };
    });
  }

  async recordReceipt(orgId: string, userId: string, b: RecordReceiptDto) {
    return this.db.withTenantTx(orgId, async (client) => {
      const mat = (
        await client.query(`SELECT * FROM materials WHERE organization_id = $1 AND id = $2`, [orgId, b.materialId])
      ).rows[0];
      if (!mat) throw new NotFoundException('Material not found');

      let status: 'pending' | 'partial' | 'received' = 'pending';
      if (b.receivedQuantity > 0 && b.receivedQuantity < b.expectedQuantity) status = 'partial';
      else if (b.receivedQuantity >= b.expectedQuantity && b.receivedQuantity > 0) status = 'received';

      const receipt = (
        await client.query(
           `INSERT INTO material_receipts (
              organization_id, material_id, unit_id, receipt_number, supplier_reference,
              expected_quantity, received_quantity, status, expected_date, received_at, notes
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, CASE WHEN $7::numeric > 0 THEN now() ELSE NULL END, $10)
            RETURNING *`,
          [
            orgId,
            b.materialId,
            b.unitId ?? null,
            b.receiptNumber.trim().toUpperCase(),
            b.supplierReference?.trim() ?? null,
            b.expectedQuantity,
            b.receivedQuantity,
            status,
            b.expectedDate ?? null,
            b.notes?.trim() ?? null,
          ],
        )
      ).rows[0];

      if (b.receivedQuantity > 0) {
        let item = (
          await client.query(
            `SELECT * FROM inventory_items
             WHERE organization_id = $1 AND material_id = $2 AND unit_id IS NOT DISTINCT FROM $3
             FOR UPDATE`,
            [orgId, b.materialId, b.unitId ?? null],
          )
        ).rows[0];

        if (!item) {
          item = (
            await client.query(
              `INSERT INTO inventory_items (organization_id, material_id, unit_id, available_quantity, reorder_level)
               VALUES ($1, $2, $3, $4, $5)
               RETURNING *`,
              [orgId, b.materialId, b.unitId ?? null, b.receivedQuantity, mat.reorder_level],
            )
          ).rows[0];
        } else {
          item = (
            await client.query(
              `UPDATE inventory_items
               SET available_quantity = available_quantity + $3, updated_at = now()
               WHERE organization_id = $1 AND id = $2
               RETURNING *`,
              [orgId, item.id, b.receivedQuantity],
            )
          ).rows[0];
        }

        await client.query(
          `INSERT INTO inventory_movements (
             organization_id, material_id, inventory_item_id, receipt_id, movement_type,
             quantity_delta, reference_note, created_by_user_id
           ) VALUES ($1, $2, $3, $4, 'receipt', $5, $6, $7)`,
          [orgId, b.materialId, item.id, receipt.id, b.receivedQuantity, `Receipt ${receipt.receipt_number}`, userId],
        );
      }

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: userId,
        action: 'material_receipt.recorded',
        resourceType: 'material_receipt',
        resourceId: receipt.id,
        status: 'success',
        details: { receiptNumber: receipt.receipt_number, receivedQuantity: b.receivedQuantity, status },
      });

      return receipt;
    });
  }

  async allocateForOrder(
    orgId: string,
    userId: string,
    b: AllocateMaterialDto,
    source: 'user' | 'agent' = 'user',
    agentRunId?: string,
  ) {
    return this.db.withTenantTx(orgId, async (client) => {
      const order = (
        await client.query(`SELECT id, unit_id FROM orders WHERE organization_id = $1 AND id = $2`, [orgId, b.orderId])
      ).rows[0];
      if (!order) throw new NotFoundException('Order not found');

      const existingAlloc = (
        await client.query(
          `SELECT * FROM material_allocations WHERE organization_id = $1 AND order_id = $2 AND material_id = $3 FOR UPDATE`,
          [orgId, b.orderId, b.materialId],
        )
      ).rows[0];

      const effectiveUnitId = b.unitId ?? order.unit_id ?? null;
      let item = (
        await client.query(
          b.unitId
            ? `SELECT * FROM inventory_items
               WHERE organization_id = $1 AND material_id = $2 AND unit_id = $3::uuid
               FOR UPDATE`
            : `SELECT * FROM inventory_items
               WHERE organization_id = $1 AND material_id = $2
               ORDER BY (id = $3::uuid) DESC NULLS LAST, (unit_id IS NOT DISTINCT FROM $4::uuid) DESC, available_quantity DESC
               LIMIT 1
               FOR UPDATE`,
          b.unitId ? [orgId, b.materialId, b.unitId] : [orgId, b.materialId, existingAlloc?.inventory_item_id ?? null, effectiveUnitId],
        )
      ).rows[0];

      const alreadyReserved = Number(existingAlloc?.reserved_quantity ?? 0);
      const alreadyConsumed = Number(existingAlloc?.consumed_quantity ?? 0);
      const neededTotal = Number(b.requiredQuantity);
      const stillNeeded = Math.max(0, neededTotal - alreadyReserved - alreadyConsumed);
      const availableNow = Number(item?.available_quantity ?? 0);
      const toReserve = Math.min(stillNeeded, availableNow);

      if (toReserve > 0 && item) {
        await client.query(
          `UPDATE inventory_items
           SET available_quantity = available_quantity - $3,
               reserved_quantity = reserved_quantity + $3,
               updated_at = now()
           WHERE organization_id = $1 AND id = $2`,
          [orgId, item.id, toReserve],
        );

        await client.query(
          `INSERT INTO inventory_movements (
             organization_id, material_id, inventory_item_id, order_id, movement_type,
             quantity_delta, reference_note, created_by_user_id
           ) VALUES ($1, $2, $3, $4, 'reserve', $5, 'Allocated to order', $6)`,
          [orgId, b.materialId, item.id, b.orderId, -toReserve, userId],
        );
      }

      const newReserved = alreadyReserved + toReserve;
      const shortage = Math.max(0, neededTotal - newReserved - alreadyConsumed);
      const status =
        shortage === 0 ? 'allocated' : newReserved > 0 || alreadyConsumed > 0 ? 'partial' : 'shortage';

      if (toReserve === 0 && shortage > 0 && source === 'agent' && availableNow <= 0) {
        throw new BadRequestException('Insufficient available inventory to reserve additional material');
      }

      const allocation = (
        await client.query(
          `INSERT INTO material_allocations (
             organization_id, order_id, material_id, inventory_item_id,
             required_quantity, reserved_quantity, consumed_quantity, shortage_quantity, status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (organization_id, order_id, material_id)
           DO UPDATE SET
             inventory_item_id = COALESCE(EXCLUDED.inventory_item_id, material_allocations.inventory_item_id),
             required_quantity = EXCLUDED.required_quantity,
             reserved_quantity = EXCLUDED.reserved_quantity,
             shortage_quantity = EXCLUDED.shortage_quantity,
             status = EXCLUDED.status,
             updated_at = now()
           RETURNING *`,
          [
            orgId,
            b.orderId,
            b.materialId,
            item?.id ?? null,
            neededTotal,
            newReserved,
            alreadyConsumed,
            shortage,
            status,
          ],
        )
      ).rows[0];

      await this.audit.logInTx(client, orgId, {
        actorType: source,
        actorUserId: userId,
        agentRunId: agentRunId ?? null,
        action: 'material.allocated',
        resourceType: 'material_allocation',
        resourceId: allocation.id,
        status: 'success',
        details: {
          orderId: b.orderId,
          materialId: b.materialId,
          reservedAdded: toReserve,
          shortageQuantity: shortage,
        },
      });

      return allocation;
    });
  }

  async listStock(orgId: string) {
    return this.db.tenant(
      orgId,
      `SELECT m.id AS material_id, m.sku, m.name, m.category, m.unit_of_measurement,
              m.default_supplier_name, m.default_supplier_contact, m.lead_time_days,
              COALESCE(ii.id, NULL) AS inventory_item_id,
              ii.unit_id,
              mu.name AS unit_name,
              COALESCE(ii.available_quantity, 0)::numeric AS available_quantity,
              COALESCE(ii.reserved_quantity, 0)::numeric AS reserved_quantity,
              COALESCE(ii.reorder_level, m.reorder_level)::numeric AS reorder_level,
              COALESCE((SELECT sum(ma.required_quantity) FROM material_allocations ma WHERE ma.organization_id = m.organization_id AND ma.material_id = m.id), 0)::numeric AS total_required_quantity,
              COALESCE((SELECT sum(ma.shortage_quantity) FROM material_allocations ma WHERE ma.organization_id = m.organization_id AND ma.material_id = m.id), 0)::numeric AS total_shortage_quantity
       FROM materials m
       LEFT JOIN inventory_items ii ON ii.organization_id = m.organization_id AND ii.material_id = m.id
       LEFT JOIN manufacturing_units mu ON mu.organization_id = ii.organization_id AND mu.id = ii.unit_id
       ORDER BY m.name ASC`,
    );
  }

  async listReceipts(orgId: string) {
    return this.db.tenant(
      orgId,
      `SELECT mr.*, m.sku, m.name AS material_name, m.unit_of_measurement
       FROM material_receipts mr
       JOIN materials m ON m.organization_id = mr.organization_id AND m.id = mr.material_id
       ORDER BY mr.created_at DESC`,
    );
  }

  async listAllocations(orgId: string, orderId?: string) {
    if (orderId) {
      return this.db.tenant(
        orgId,
        `SELECT ma.*, o.order_number, m.sku, m.name AS material_name, m.unit_of_measurement
         FROM material_allocations ma
         JOIN orders o ON o.organization_id = ma.organization_id AND o.id = ma.order_id
         JOIN materials m ON m.organization_id = ma.organization_id AND m.id = ma.material_id
         WHERE ma.order_id = $1
         ORDER BY o.order_number, m.name`,
        [orderId],
      );
    }
    return this.db.tenant(
      orgId,
      `SELECT ma.*, o.order_number, m.sku, m.name AS material_name, m.unit_of_measurement
       FROM material_allocations ma
       JOIN orders o ON o.organization_id = ma.organization_id AND o.id = ma.order_id
       JOIN materials m ON m.organization_id = ma.organization_id AND m.id = ma.material_id
       ORDER BY ma.shortage_quantity DESC, o.order_number`,
    );
  }

  async listShortages(orgId: string) {
    return this.db.tenant(
      orgId,
      `SELECT ma.*, o.order_number, o.buyer_name, o.expected_delivery_date, o.status AS order_status,
              m.sku, m.name AS material_name, m.unit_of_measurement,
              m.default_supplier_name, m.default_supplier_contact, m.lead_time_days,
              COALESCE(ii.available_quantity, 0)::numeric AS available_quantity,
              (SELECT json_agg(
                 json_build_object(
                   'id', mr.id,
                   'receipt_number', mr.receipt_number,
                   'status', mr.status,
                   'expected_quantity', mr.expected_quantity,
                   'received_quantity', mr.received_quantity,
                   'expected_date', mr.expected_date,
                   'supplier_reference', mr.supplier_reference
                 ) ORDER BY mr.expected_date ASC NULLS LAST
               )
               FROM material_receipts mr
               WHERE mr.organization_id = ma.organization_id AND mr.material_id = ma.material_id AND mr.status IN ('pending','partial','delayed')) AS incoming_receipts
       FROM material_allocations ma
       JOIN orders o ON o.organization_id = ma.organization_id AND o.id = ma.order_id
       JOIN materials m ON m.organization_id = ma.organization_id AND m.id = ma.material_id
       LEFT JOIN inventory_items ii ON ii.organization_id = ma.organization_id AND ii.id = ma.inventory_item_id
       WHERE ma.shortage_quantity > 0
       ORDER BY ma.shortage_quantity DESC, o.expected_delivery_date ASC NULLS LAST`,
    );
  }
}
