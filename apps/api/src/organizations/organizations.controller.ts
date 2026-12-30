import { Body, Controller, Get, Param, Post, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { Need } from '../common/decorators/require-perm.decorator';
import { AuthGuard } from '../common/guards/auth.guard';
import { DatabaseService } from '../database/database.service';
import { DemoSeedService } from './demo-seed.service';
import { CreateDepartmentDto, CreateOrgDto, CreateUnitDto } from './organizations.dto';

@Controller('organizations')
@UseGuards(AuthGuard)
export class OrganizationsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly demoSeed: DemoSeedService,
  ) {}

  @Get()
  listMyOrgs(@Req() r: any) {
    return this.db.query('SELECT * FROM user_organizations($1)', [r.userId]);
  }

  @Post()
  async create(@Req() r: any, @Body() b: CreateOrgDto) {
    try {
      const row = await this.db.one<{ id: string }>('SELECT create_org($1,$2,$3) AS id', [
        r.userId,
        b.legalName.trim(),
        b.gstin ?? null,
      ]);
      if (row?.id) {
        await this.audit.log(row.id, {
          actorType: 'user',
          actorUserId: r.userId,
          action: 'organization.created',
          resourceType: 'organization',
          resourceId: row.id,
          status: 'success',
          details: { legalName: b.legalName.trim() },
        });
      }
      return row;
    } catch (e: any) {
      if (e?.code === '23503') throw new UnauthorizedException();
      throw e;
    }
  }

  @Get(':org/dashboard')
  @Need('orders.read')
  async dashboard(@Param('org') orgId: string) {
    return this.db.withTenantTx(orgId, async (client) => {
      const orderStats = (
        await client.query(
          `SELECT
             count(*)::int AS total_orders,
             count(*) FILTER (WHERE status NOT IN ('dispatched', 'cancelled'))::int AS active_orders,
             count(*) FILTER (
               WHERE status = 'delayed'
                  OR (expected_delivery_date IS NOT NULL AND expected_delivery_date < CURRENT_DATE AND status NOT IN ('dispatched', 'cancelled'))
             )::int AS delayed_orders,
             count(*) FILTER (
               WHERE status IN ('material_pending', 'qc_hold')
                  OR (expected_delivery_date IS NOT NULL AND expected_delivery_date <= CURRENT_DATE + 2 AND status NOT IN ('dispatched', 'cancelled', 'delayed'))
             )::int AS orders_at_risk
           FROM orders`,
        )
      ).rows[0];

      const stageStats = (
        await client.query(
          `SELECT
             count(*)::int AS total_stage_instances,
             count(*) FILTER (WHERE status = 'completed')::int AS completed_stages,
             count(*) FILTER (WHERE status = 'in_progress')::int AS active_stages,
             count(*) FILTER (WHERE status = 'delayed')::int AS delayed_stages,
             count(*) FILTER (WHERE status = 'rework')::int AS rework_stages,
             COALESCE(sum(planned_quantity), 0)::int AS total_planned_units,
             COALESCE(sum(completed_quantity), 0)::int AS total_completed_units
           FROM production_stage_instances`,
        )
      ).rows[0];

      const shortageCount = (
        await client.query(
          `SELECT
             count(*) FILTER (WHERE shortage_quantity > 0)::int AS open_shortages,
             COALESCE(sum(shortage_quantity), 0)::numeric AS total_shortage_qty
           FROM material_allocations`,
        )
      ).rows[0];

      const qcIssues = (
        await client.query(
          `SELECT
             count(*) FILTER (WHERE status IN ('rework_required', 'rejected'))::int AS open_quality_issues,
             COALESCE(sum(rework_quantity), 0)::int AS total_rework_units,
             COALESCE(sum(rejected_quantity), 0)::int AS total_rejected_units
           FROM quality_checks`,
        )
      ).rows[0];

      const recentActivity = (
        await client.query(
          `SELECT id, actor_type, action, resource_type, resource_id, status, details, created_at
           FROM audit_logs
           ORDER BY created_at DESC
           LIMIT 15`,
        )
      ).rows;

      return {
        orders: orderStats,
        production: stageStats,
        inventory: shortageCount,
        quality: qcIssues,
        recentActivity,
      };
    });
  }

  @Get(':org/units')
  @Need('workflows.read')
  listUnits(@Param('org') orgId: string) {
    return this.db.tenant(orgId, 'SELECT * FROM manufacturing_units ORDER BY name');
  }

  @Post(':org/units')
  @Need('workflows.manage')
  async createUnit(@Param('org') orgId: string, @Req() r: any, @Body() b: CreateUnitDto) {
    return this.db.withTenantTx(orgId, async (client) => {
      const row = (
        await client.query(
          `INSERT INTO manufacturing_units (organization_id, name, code, location)
           VALUES ($1, $2, $3, $4)
           RETURNING *`,
          [orgId, b.name.trim(), b.code.trim().toUpperCase(), b.location?.trim() ?? null],
        )
      ).rows[0];
      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: r.userId,
        action: 'unit.created',
        resourceType: 'manufacturing_unit',
        resourceId: row.id,
        status: 'success',
        details: { code: row.code, name: row.name },
      });
      return row;
    });
  }

  @Get(':org/departments')
  @Need('workflows.read')
  listDepartments(@Param('org') orgId: string) {
    return this.db.tenant(orgId, 'SELECT * FROM departments ORDER BY name');
  }

  @Post(':org/departments')
  @Need('workflows.manage')
  async createDepartment(@Param('org') orgId: string, @Req() r: any, @Body() b: CreateDepartmentDto) {
    return this.db.withTenantTx(orgId, async (client) => {
      const row = (
        await client.query(
          `INSERT INTO departments (organization_id, unit_id, name, code, daily_capacity_units)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING *`,
          [
            orgId,
            b.unitId ?? null,
            b.name.trim(),
            b.code.trim().toUpperCase(),
            b.dailyCapacityUnits ?? 100,
          ],
        )
      ).rows[0];
      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: r.userId,
        action: 'department.created',
        resourceType: 'department',
        resourceId: row.id,
        status: 'success',
        details: { code: row.code, name: row.name },
      });
      return row;
    });
  }

  @Post(':org/demo/seed')
  @Need('organizations.manage')
  seedDemo(@Param('org') orgId: string, @Req() r: any) {
    return this.demoSeed.seedApparelDemo(orgId, r.userId);
  }
}
