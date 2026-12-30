import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class DemoSeedService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async seedApparelDemo(orgId: string, userId: string) {
    return this.db.withTenantTx(orgId, async (client) => {
      // 1. Manufacturing Unit
      const unit = (
        await client.query(
          `INSERT INTO manufacturing_units (organization_id, name, code, location)
           VALUES ($1, 'Unit-A Apparel Export Facility (Synthetic Demo)', 'UNIT-APP-01', 'Bengaluru Industrial Estate')
           ON CONFLICT (organization_id, code) DO UPDATE SET name = EXCLUDED.name
           RETURNING *`,
          [orgId],
        )
      ).rows[0];

      // 2. Departments with realistic daily capacities (including Stitch Line B backup!)
      const deptSpecs = [
        { code: 'PROC', name: 'Procurement & Raw Material Stores', cap: 2000 },
        { code: 'CUT', name: 'Cutting Floor', cap: 1200 },
        { code: 'STITCH-A', name: 'Stitching Line A (Primary)', cap: 220 },
        { code: 'STITCH-B', name: 'Stitching Line B (Backup Heavyweight)', cap: 350 },
        { code: 'OVER', name: 'Overlocking Bay', cap: 600 },
        { code: 'THRD', name: 'Thread Cutting & Trimming', cap: 800 },
        { code: 'PRESS', name: 'Steam Pressing', cap: 700 },
        { code: 'PACK', name: 'Packing & Carton Labeling', cap: 900 },
        { code: 'DISP', name: 'Logistics & Dispatch', cap: 1000 },
      ];
      const deptsByCode: Record<string, any> = {};
      for (const d of deptSpecs) {
        deptsByCode[d.code] = (
          await client.query(
            `INSERT INTO departments (organization_id, unit_id, name, code, daily_capacity_units)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (organization_id, code) DO UPDATE SET daily_capacity_units = EXCLUDED.daily_capacity_units
             RETURNING *`,
            [orgId, unit.id, d.name, d.code, d.cap],
          )
        ).rows[0];
      }

      // 3. Configurable 9-Stage Apparel Production Workflow
      const workflow = (
        await client.query(
          `INSERT INTO production_workflows (organization_id, name, industry, description, is_default, active)
           VALUES (
             $1,
             'Apparel Cut-to-Dispatch 9-Stage Workflow',
             'apparel',
             'Synthetic demo configurable apparel pipeline: Order Received -> Raw Material Arrival -> Cutting -> Stitching -> Overlocking -> Thread Cutting -> Pressing -> Packing -> Dispatch',
             true,
             true
           )
           ON CONFLICT (organization_id, name) DO UPDATE SET is_default = true
           RETURNING *`,
          [orgId],
        )
      ).rows[0];

      const stageDefs = [
        { pos: 1, code: 'ORDER_RECEIVED', name: 'Order Received', dept: 'PROC', sla: 12, req: true, qc: false },
        { pos: 2, code: 'RAW_MATERIAL_ARRIVAL', name: 'Raw Material Arrival', dept: 'PROC', sla: 48, req: true, qc: true },
        { pos: 3, code: 'CUTTING', name: 'Cutting', dept: 'CUT', sla: 24, req: true, qc: false },
        { pos: 4, code: 'STITCHING', name: 'Stitching', dept: 'STITCH-A', sla: 72, req: true, qc: true },
        { pos: 5, code: 'OVERLOCKING', name: 'Overlocking', dept: 'OVER', sla: 24, req: true, qc: false },
        { pos: 6, code: 'THREAD_CUTTING', name: 'Thread Cutting', dept: 'THRD', sla: 16, req: true, qc: false },
        { pos: 7, code: 'PRESSING', name: 'Pressing', dept: 'PRESS', sla: 16, req: true, qc: false },
        { pos: 8, code: 'PACKING', name: 'Packing', dept: 'PACK', sla: 12, req: true, qc: true },
        { pos: 9, code: 'DISPATCH', name: 'Dispatch', dept: 'DISP', sla: 8, req: true, qc: false },
      ];

      const stagesByPos: any[] = [];
      for (const sd of stageDefs) {
        const existing = (
          await client.query(
            `SELECT * FROM production_workflow_stages WHERE organization_id = $1 AND workflow_id = $2 AND position = $3`,
            [orgId, workflow.id, sd.pos],
          )
        ).rows[0];
        if (existing) {
          stagesByPos.push(existing);
        } else {
          const inserted = (
            await client.query(
              `INSERT INTO production_workflow_stages (
                 organization_id, workflow_id, department_id, name, code, position, required, needs_qc, sla_hours
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
               RETURNING *`,
              [orgId, workflow.id, deptsByCode[sd.dept].id, sd.name, sd.code, sd.pos, sd.req, sd.qc, sd.sla],
            )
          ).rows[0];
          stagesByPos.push(inserted);
        }
      }

      for (let i = 1; i < stagesByPos.length; i++) {
        await client.query(
          `INSERT INTO stage_dependencies (organization_id, workflow_id, stage_id, depends_on_stage_id, dependency_type)
           VALUES ($1, $2, $3, $4, 'finish_to_start')
           ON CONFLICT DO NOTHING`,
          [orgId, workflow.id, stagesByPos[i].id, stagesByPos[i - 1].id],
        );
      }

      // 4. Materials, Inventory Items & Supplier Receipts
      const matDefs = [
        {
          sku: 'MAT-COT-240',
          name: '240 GSM Combed Cotton Jersey (Navy) [Demo]',
          category: 'fabric',
          uom: 'meters',
          reorder: 250,
          avail: 420,
          supplier: 'Kaveri Spinning Mills Ltd',
          contact: 'dispatch-demo@kaverimills.example',
          lead: 5,
        },
        {
          sku: 'MAT-DENIM-12',
          name: '12oz Stretch Indigo Denim [Demo]',
          category: 'fabric',
          uom: 'meters',
          reorder: 300,
          avail: 0,
          supplier: 'Arvind Indigo Works',
          contact: 'supply-demo@arvind.example',
          lead: 7,
        },
        {
          sku: 'MAT-YKK-ZIP',
          name: 'Brass Metal Zippers 18cm [Demo]',
          category: 'trims',
          uom: 'pcs',
          reorder: 400,
          avail: 0,
          supplier: 'FastenPro Hardware Co',
          contact: 'orders-demo@fastenpro.example',
          lead: null,
        },
        {
          sku: 'MAT-POLY-THRD',
          name: 'Spun Polyester Core Thread #40 [Demo]',
          category: 'trims',
          uom: 'cones',
          reorder: 50,
          avail: 180,
          supplier: 'CoatLine Threads',
          contact: 'cs-demo@coatline.example',
          lead: 3,
        },
      ];

      const materialsBySku: Record<string, { mat: any; item: any }> = {};
      for (const m of matDefs) {
        let mat = (
          await client.query(`SELECT * FROM materials WHERE organization_id = $1 AND sku = $2`, [orgId, m.sku])
        ).rows[0];
        if (!mat) {
          mat = (
            await client.query(
              `INSERT INTO materials (
                 organization_id, sku, name, category, unit_of_measurement,
                 reorder_level, default_supplier_name, default_supplier_contact, lead_time_days
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
              [orgId, m.sku, m.name, m.category, m.uom, m.reorder, m.supplier, m.contact, m.lead],
            )
          ).rows[0];
        }
        let item = (
          await client.query(
            `SELECT * FROM inventory_items WHERE organization_id = $1 AND material_id = $2 AND unit_id = $3`,
            [orgId, mat.id, unit.id],
          )
        ).rows[0];
        if (!item) {
          item = (
            await client.query(
              `INSERT INTO inventory_items (organization_id, material_id, unit_id, available_quantity, reserved_quantity, reorder_level)
               VALUES ($1, $2, $3, $4, 0, $5) RETURNING *`,
              [orgId, mat.id, unit.id, m.avail, m.reorder],
            )
          ).rows[0];
        }
        materialsBySku[m.sku] = { mat, item };
      }

      // Material receipts (one delayed/partial with ETA, one pending WITHOUT supplier ETA to test missing data!)
      await client.query(
        `INSERT INTO material_receipts (
           organization_id, material_id, unit_id, receipt_number, supplier_reference,
           expected_quantity, received_quantity, status, expected_date, notes
         ) VALUES
           ($1, $2, $3, 'PO-DEN-8801', 'Arvind Indigo PO#8801', 900, 300, 'partial', CURRENT_DATE + 4, 'Synthetic demo partial fabric shipment'),
           ($1, $4, $3, 'PO-ZIP-4410', 'FastenPro PO#4410', 600, 0, 'pending', NULL, 'Supplier ETA not yet confirmed')
         ON CONFLICT (organization_id, receipt_number) DO NOTHING`,
        [orgId, materialsBySku['MAT-DENIM-12'].mat.id, unit.id, materialsBySku['MAT-YKK-ZIP'].mat.id],
      );

      // 5. Demo Orders (Deterministic by order_number — skip if already seeded so existing data is preserved!)
      const existing1042 = (
        await client.query(`SELECT id FROM orders WHERE organization_id = $1 AND order_number = 'ORD-1042'`, [orgId])
      ).rows[0];

      if (!existing1042) {
        // --- ORDER ORD-1042: Primary Delayed Recovery Scenario ---
        const ord1042 = (
          await client.query(
            `INSERT INTO orders (
               organization_id, order_number, buyer_name, buyer_reference,
               order_date, expected_delivery_date, product_description,
               quantity, priority, status, workflow_id, unit_id, notes
             ) VALUES (
               $1, 'ORD-1042', 'Nordic Urban Retail (Synthetic Demo)', 'PO-NUR-2026-42',
               CURRENT_DATE - 10, CURRENT_DATE - 1,
               'Men''s Heavyweight 240 GSM Combed Cotton Polo Shirts (Navy)',
               1000, 'urgent', 'delayed', $2, $3,
               'SYNTHETIC DEMO DATA: Stitching bottleneck on Line A + 300m cotton shortage + 25 pcs inline rework.'
             ) RETURNING *`,
            [orgId, workflow.id, unit.id],
          )
        ).rows[0];

        await client.query(
          `INSERT INTO order_items (organization_id, order_id, sku, style_name, size, color, quantity)
           VALUES
             ($1, $2, 'POLO-NVY-M', 'Heavyweight Cotton Polo', 'M', 'Navy', 500),
             ($1, $2, 'POLO-NVY-L', 'Heavyweight Cotton Polo', 'L', 'Navy', 500)`,
          [orgId, ord1042.id],
        );

        await client.query(
          `INSERT INTO order_status_history (organization_id, order_id, previous_status, new_status, changed_by_user_id, reason, source)
           VALUES
             ($1, $2, NULL, 'received', $3, 'Synthetic demo order created', 'system'),
             ($1, $2, 'received', 'in_production', $3, 'Cutting batch released', 'system'),
             ($1, $2, 'in_production', 'delayed', $3, 'Two flatlock machines went offline on Stitching Line A', 'system')`,
          [orgId, ord1042.id, userId],
        );

        await client.query(
          `INSERT INTO material_allocations (
             organization_id, order_id, material_id, inventory_item_id,
             required_quantity, reserved_quantity, consumed_quantity, shortage_quantity, status
           ) VALUES
             ($1, $2, $3, $4, 1800, 1500, 0, 300, 'partial'),
             ($1, $2, $5, $6, 80, 80, 0, 0, 'allocated')`,
          [
            orgId,
            ord1042.id,
            materialsBySku['MAT-COT-240'].mat.id,
            materialsBySku['MAT-COT-240'].item.id,
            materialsBySku['MAT-POLY-THRD'].mat.id,
            materialsBySku['MAT-POLY-THRD'].item.id,
          ],
        );

        const batch1042 = (
          await client.query(
            `INSERT INTO production_batches (
               organization_id, order_id, workflow_id, unit_id, batch_number,
               planned_quantity, completed_quantity, rejected_quantity, status, started_at
             ) VALUES ($1, $2, $3, $4, 'BATCH-1042-01', 1000, 0, 15, 'delayed', now() - interval '8 days')
             RETURNING *`,
            [orgId, ord1042.id, workflow.id, unit.id],
          )
        ).rows[0];

        const stageInstances1042: any[] = [];
        for (const ws of stagesByPos) {
          let stStatus = 'pending';
          let completed = 0;
          let rejected = 0;
          let rework = 0;
          let delayReason: string | null = null;
          let plannedEndExpr = `now() + interval '${ws.position * 12} hours'`;

          if (ws.position <= 3) {
            stStatus = 'completed';
            completed = 1000;
            plannedEndExpr = `now() - interval '${(5 - ws.position) * 24} hours'`;
          } else if (ws.position === 4) {
            stStatus = 'delayed';
            completed = 320;
            rejected = 15;
            rework = 25;
            delayReason = 'Two flatlock machines offline on Stitching Line A; 665 pcs pending before Overlocking';
            plannedEndExpr = `now() - interval '12 hours'`;
          }

          const psi = (
            await client.query(
              `INSERT INTO production_stage_instances (
                 organization_id, batch_id, workflow_stage_id, department_id, stage_name, position,
                 status, planned_quantity, completed_quantity, rejected_quantity, rework_quantity,
                 planned_start_at, planned_end_at, actual_start_at, actual_end_at, delay_reason
               ) VALUES (
                 $1, $2, $3, $4, $5, $6,
                 $7, 1000, $8, $9, $10,
                 now() - interval '7 days', ${plannedEndExpr},
                 CASE WHEN $6 <= 4 THEN now() - interval '6 days' ELSE NULL END,
                 CASE WHEN $6 <= 3 THEN now() - interval '2 days' ELSE NULL END,
                 $11
               ) RETURNING *`,
              [orgId, batch1042.id, ws.id, ws.department_id, ws.name, ws.position, stStatus, completed, rejected, rework, delayReason],
            )
          ).rows[0];
          stageInstances1042.push(psi);
        }

        const stitchStage = stageInstances1042.find((s) => s.position === 4);
        const qcCheck1042 = (
          await client.query(
            `INSERT INTO quality_checks (
               organization_id, batch_id, stage_instance_id, inspector_user_id, inspector_name,
               inspected_quantity, passed_quantity, rejected_quantity, rework_quantity, status, notes
             ) VALUES ($1, $2, $3, $4, 'Asha Nair (QC Lead)', 360, 320, 15, 25, 'rework_required', 'Inline seam inspection on partial stitching output')
             RETURNING *`,
            [orgId, batch1042.id, stitchStage.id, userId],
          )
        ).rows[0];

        await client.query(
          `INSERT INTO quality_defects (organization_id, quality_check_id, defect_code, description, severity, quantity)
           VALUES ($1, $2, 'STITCH-SKIP', 'Skipped lockstitch seam on collar placket', 'major', 25)`,
          [orgId, qcCheck1042.id],
        );

        // --- ORDER ORD-1043: Pure Material Shortage + Missing ETA Scenario ---
        const ord1043 = (
          await client.query(
            `INSERT INTO orders (
               organization_id, order_number, buyer_name, buyer_reference,
               order_date, expected_delivery_date, product_description,
               quantity, priority, status, workflow_id, unit_id, notes
             ) VALUES (
               $1, 'ORD-1043', 'Metro Workwear Co (Synthetic Demo)', 'MW-772',
               CURRENT_DATE - 6, CURRENT_DATE + 3,
               'Selvedge Indigo Utility Jackets with Brass Zippers',
               600, 'high', 'material_pending', $2, $3,
               'SYNTHETIC DEMO DATA: Blocked by zero available denim & zipper stock + missing zipper PO ETA.'
             ) RETURNING *`,
            [orgId, workflow.id, unit.id],
          )
        ).rows[0];

        await client.query(
          `INSERT INTO material_allocations (
             organization_id, order_id, material_id, inventory_item_id,
             required_quantity, reserved_quantity, consumed_quantity, shortage_quantity, status
           ) VALUES
             ($1, $2, $3, $4, 1200, 300, 0, 900, 'partial'),
             ($1, $2, $5, $6, 600, 0, 0, 600, 'shortage')`,
          [
            orgId,
            ord1043.id,
            materialsBySku['MAT-DENIM-12'].mat.id,
            materialsBySku['MAT-DENIM-12'].item.id,
            materialsBySku['MAT-YKK-ZIP'].mat.id,
            materialsBySku['MAT-YKK-ZIP'].item.id,
          ],
        );

        const batch1043 = (
          await client.query(
            `INSERT INTO production_batches (
               organization_id, order_id, workflow_id, unit_id, batch_number,
               planned_quantity, status, started_at
             ) VALUES ($1, $2, $3, $4, 'BATCH-1043-01', 600, 'delayed', now() - interval '4 days') RETURNING *`,
            [orgId, ord1043.id, workflow.id, unit.id],
          )
        ).rows[0];

        for (const ws of stagesByPos) {
          const stStatus = ws.position === 1 ? 'completed' : ws.position === 2 ? 'delayed' : 'pending';
          const comp = ws.position === 1 ? 600 : 0;
          await client.query(
            `INSERT INTO production_stage_instances (
               organization_id, batch_id, workflow_stage_id, department_id, stage_name, position,
               status, planned_quantity, completed_quantity, planned_end_at, delay_reason
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, 600, $8, now() + interval '1 day', $9)`,
            [
              orgId,
              batch1043.id,
              ws.id,
              ws.department_id,
              ws.name,
              ws.position,
              stStatus,
              comp,
              ws.position === 2 ? 'Awaiting 900m denim receipt PO-DEN-8801 & 600 zippers (PO-ZIP-4410 ETA unknown)' : null,
            ],
          );
        }

        // --- ORDER ORD-1044: Quality Rework Hold Scenario ---
        const ord1044 = (
          await client.query(
            `INSERT INTO orders (
               organization_id, order_number, buyer_name, buyer_reference,
               order_date, expected_delivery_date, product_description,
               quantity, priority, status, workflow_id, unit_id, notes
             ) VALUES (
               $1, 'ORD-1044', 'Alpine Athleisure (Synthetic Demo)', 'ALP-904',
               CURRENT_DATE - 8, CURRENT_DATE + 5,
               'Performance French Terry Pullover Hoodie',
               400, 'normal', 'qc_hold', $2, $3,
               'SYNTHETIC DEMO DATA: QC rework hold triggered after Overlocking seam tension defects.'
             ) RETURNING *`,
            [orgId, workflow.id, unit.id],
          )
        ).rows[0];

        const batch1044 = (
          await client.query(
            `INSERT INTO production_batches (
               organization_id, order_id, workflow_id, unit_id, batch_number,
               planned_quantity, completed_quantity, status, started_at
             ) VALUES ($1, $2, $3, $4, 'BATCH-1044-01', 400, 0, 'qc_hold', now() - interval '5 days') RETURNING *`,
            [orgId, ord1044.id, workflow.id, unit.id],
          )
        ).rows[0];

        let overStage1044: any = null;
        for (const ws of stagesByPos) {
          const stStatus = ws.position <= 4 ? 'completed' : ws.position === 5 ? 'rework' : 'pending';
          const comp = ws.position <= 4 ? 400 : ws.position === 5 ? 340 : 0;
          const rew = ws.position === 5 ? 60 : 0;
          const row = (
            await client.query(
              `INSERT INTO production_stage_instances (
                 organization_id, batch_id, workflow_stage_id, department_id, stage_name, position,
                 status, planned_quantity, completed_quantity, rework_quantity, delay_reason
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, 400, $8, $9, $10) RETURNING *`,
              [
                orgId,
                batch1044.id,
                ws.id,
                ws.department_id,
                ws.name,
                ws.position,
                stStatus,
                comp,
                rew,
                ws.position === 5 ? 'Overlock tension out of spec on 60 hoodies' : null,
              ],
            )
          ).rows[0];
          if (ws.position === 5) overStage1044 = row;
        }

        const qcCheck1044 = (
          await client.query(
            `INSERT INTO quality_checks (
               organization_id, batch_id, stage_instance_id, inspector_user_id, inspector_name,
               inspected_quantity, passed_quantity, rejected_quantity, rework_quantity, status, notes
             ) VALUES ($1, $2, $3, $4, 'Rohan Verma (QC)', 400, 340, 0, 60, 'rework_required', 'Uneven seam tension on 60 hoodies')
             RETURNING *`,
            [orgId, batch1044.id, overStage1044.id, userId],
          )
        ).rows[0];

        await client.query(
          `INSERT INTO quality_defects (organization_id, quality_check_id, defect_code, description, severity, quantity)
           VALUES ($1, $2, 'OVER-TENSION', 'Loose overlock seam tension along left raglan sleeve', 'major', 60)`,
          [orgId, qcCheck1044.id],
        );

        // --- ORDER ORD-1045: Healthy On-Track Order ---
        const ord1045 = (
          await client.query(
            `INSERT INTO orders (
               organization_id, order_number, buyer_name, buyer_reference,
               order_date, expected_delivery_date, product_description,
               quantity, priority, status, workflow_id, unit_id, notes
             ) VALUES (
               $1, 'ORD-1045', 'Harbor Basics (Synthetic Demo)', 'HB-119',
               CURRENT_DATE - 3, CURRENT_DATE + 9,
               'Classic Combed Crewneck Tee (White)',
               500, 'normal', 'in_production', $2, $3,
               'SYNTHETIC DEMO DATA: Running smoothly through Cutting & Stitching.'
             ) RETURNING *`,
            [orgId, workflow.id, unit.id],
          )
        ).rows[0];

        const batch1045 = (
          await client.query(
            `INSERT INTO production_batches (
               organization_id, order_id, workflow_id, unit_id, batch_number,
               planned_quantity, status, started_at
             ) VALUES ($1, $2, $3, $4, 'BATCH-1045-01', 500, 'in_progress', now() - interval '2 days') RETURNING *`,
            [orgId, ord1045.id, workflow.id, unit.id],
          )
        ).rows[0];

        for (const ws of stagesByPos) {
          const stStatus = ws.position <= 3 ? 'completed' : ws.position === 4 ? 'in_progress' : 'pending';
          const comp = ws.position <= 3 ? 500 : ws.position === 4 ? 250 : 0;
          await client.query(
            `INSERT INTO production_stage_instances (
               organization_id, batch_id, workflow_stage_id, department_id, stage_name, position,
               status, planned_quantity, completed_quantity, planned_end_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, 500, $8, now() + interval '${ws.position * 24} hours')`,
            [orgId, batch1045.id, ws.id, ws.department_id, ws.name, ws.position, stStatus, comp],
          );
        }

        await this.audit.logInTx(client, orgId, {
          actorType: 'system',
          actorUserId: userId,
          action: 'demo_data.seeded',
          resourceType: 'organization',
          resourceId: orgId,
          status: 'success',
          details: {
            synthetic: true,
            ordersCreated: ['ORD-1042', 'ORD-1043', 'ORD-1044', 'ORD-1045'],
            workflowName: workflow.name,
          },
        });
      }

      // Mark un-onboarded demo orgs as completed after seeding synthetic demo config cleanly
      await client.query(
        `UPDATE organizations
         SET settings = jsonb_set(
           COALESCE(settings, '{}'::jsonb),
           '{onboarding}',
           COALESCE(settings->'onboarding', '{}'::jsonb) || jsonb_build_object(
             'status', 'completed',
             'currentStep', 9,
             'completedAt', now(),
             'seededDemo', true
           ),
           true
         )
         WHERE id = $1
           AND COALESCE(settings->'onboarding'->>'status', 'not_started') <> 'completed'`,
        [orgId],
      );

      return {
        synthetic: true,
        alreadySeeded: Boolean(existing1042),
        unit: unit.code,
        workflowId: workflow.id,
        departmentsCount: deptSpecs.length,
        orders: ['ORD-1042', 'ORD-1043', 'ORD-1044', 'ORD-1045'],
      };
    });
  }
}
