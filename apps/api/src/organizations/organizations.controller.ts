import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { Need } from '../common/decorators/require-perm.decorator';
import { AuthGuard } from '../common/guards/auth.guard';
import { DatabaseService } from '../database/database.service';
import { DemoSeedService } from './demo-seed.service';
import { InitializeWorkspaceDto, SaveOnboardingDraftDto, TeamInviteInputDto } from './onboarding.dto';
import { OnboardingService } from './onboarding.service';
import { CreateDepartmentDto, CreateOrgDto, CreateUnitDto } from './organizations.dto';

@Controller('organizations')
@UseGuards(AuthGuard)
export class OrganizationsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly demoSeed: DemoSeedService,
    private readonly onboarding: OnboardingService,
  ) {}

  @Get()
  listMyOrgs(@Req() r: any) {
    return this.db.query('SELECT * FROM user_organizations($1)', [r.userId]);
  }

  @Get('onboarding/templates')
  getOnboardingTemplates() {
    return this.onboarding.getTemplates();
  }

  @Post('onboarding/initialize')
  createAndOnboard(@Req() r: any, @Body() dto: InitializeWorkspaceDto) {
    return this.onboarding.createAndInitialize(r.userId, dto);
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
             count(*) FILTER (WHERE status IN ('in_production', 'qc_hold', 'material_pending'))::int AS in_production_orders,
             count(*) FILTER (WHERE status IN ('dispatched', 'ready_for_dispatch'))::int AS completed_orders,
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

      const lowStockMaterials = (
        await client.query(
          `SELECT m.id, m.sku, m.name, m.category, m.unit_of_measurement,
                  COALESCE(ii.available_quantity, 0)::numeric AS available_quantity,
                  COALESCE(ii.reserved_quantity, 0)::numeric AS reserved_quantity,
                  m.reorder_level::numeric AS reorder_level
           FROM materials m
           LEFT JOIN inventory_items ii ON ii.organization_id = m.organization_id AND ii.material_id = m.id
           WHERE COALESCE(ii.available_quantity, 0) <= m.reorder_level
           ORDER BY (m.reorder_level - COALESCE(ii.available_quantity, 0)) DESC, m.name ASC
           LIMIT 10`,
        )
      ).rows;

      const departmentStatus = (
        await client.query(
          `SELECT d.id, d.name, d.code, d.daily_capacity_units,
                  count(psi.id)::int AS total_stages,
                  count(psi.id) FILTER (WHERE psi.status IN ('in_progress', 'pending'))::int AS active_stages,
                  count(psi.id) FILTER (WHERE psi.status = 'delayed')::int AS delayed_stages,
                  count(psi.id) FILTER (WHERE psi.status = 'rework')::int AS rework_stages,
                  COALESCE(sum(psi.planned_quantity), 0)::int AS planned_units,
                  COALESCE(sum(psi.completed_quantity), 0)::int AS completed_units
           FROM departments d
           LEFT JOIN production_stage_instances psi
             ON psi.organization_id = d.organization_id AND psi.department_id = d.id
           GROUP BY d.id, d.name, d.code, d.daily_capacity_units
           ORDER BY d.name ASC`,
        )
      ).rows;

      const pendingApprovals = (
        await client.query(
          `SELECT id, run_id, action_type, action_summary, tool_name, requested_at
           FROM agent_approvals
           WHERE status = 'pending'
           ORDER BY requested_at DESC
           LIMIT 10`,
        )
      ).rows;

      const agentInsights = (
        await client.query(
          `SELECT id, order_number, goal, status, current_step, diagnosis, created_at
           FROM agent_runs
           ORDER BY created_at DESC
           LIMIT 5`,
        )
      ).rows;

      const orgMeta = (
        await client.query<{ legal_name: string; gstin: string | null; settings: Record<string, any> }>(
          `SELECT legal_name, gstin, settings FROM organizations WHERE id = $1`,
          [orgId],
        )
      ).rows[0];

      return {
        orders: orderStats,
        production: stageStats,
        inventory: shortageCount,
        quality: qcIssues,
        recentActivity,
        lowStockMaterials,
        departmentStatus,
        pendingApprovals,
        agentInsights,
        organizationProfile: {
          legalName: orgMeta?.legal_name ?? null,
          gstin: orgMeta?.gstin ?? null,
          onboardingStatus: orgMeta?.settings?.onboarding?.status ?? 'not_started',
          companyProfile: orgMeta?.settings?.companyProfile ?? null,
          manufacturingProfile: orgMeta?.settings?.manufacturingProfile ?? null,
          businessConfig: orgMeta?.settings?.businessConfig ?? null,
          factoryResources: orgMeta?.settings?.factoryResources ?? null,
        },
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

  @Get(':org/onboarding')
  @Need('orders.read')
  getOnboarding(@Param('org', ParseUUIDPipe) orgId: string) {
    return this.onboarding.getOnboardingState(orgId);
  }

  @Put(':org/onboarding/draft')
  @Need('organizations.manage')
  saveOnboardingDraft(
    @Param('org', ParseUUIDPipe) orgId: string,
    @Req() r: any,
    @Body() dto: SaveOnboardingDraftDto,
  ) {
    return this.onboarding.saveDraft(orgId, r.userId, dto);
  }

  @Post(':org/onboarding/initialize')
  @Need('organizations.manage')
  initializeOrg(
    @Param('org', ParseUUIDPipe) orgId: string,
    @Req() r: any,
    @Body() dto: InitializeWorkspaceDto,
  ) {
    return this.onboarding.initializeExistingOrg(orgId, r.userId, dto);
  }

  @Get(':org/team')
  @Need('organizations.manage')
  listTeam(@Param('org', ParseUUIDPipe) orgId: string) {
    return this.onboarding.listTeam(orgId);
  }

  @Post(':org/team/invite')
  @Need('organizations.manage')
  inviteTeamMember(
    @Param('org', ParseUUIDPipe) orgId: string,
    @Req() r: any,
    @Body() dto: TeamInviteInputDto,
  ) {
    return this.onboarding.inviteMember(orgId, r.userId, dto);
  }
}
