import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { DatabaseService } from '../database/database.service';
import {
  InitializeWorkspaceDto,
  SaveOnboardingDraftDto,
  TeamInviteInputDto,
} from './onboarding.dto';
import {
  INDUSTRY_ONBOARDING_TEMPLATES,
  ROLE_PERMISSION_TEMPLATES,
} from './onboarding.templates';

function normalizeCode(raw: string, fallbackPrefix = 'CODE'): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return cleaned || `${fallbackPrefix}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

@Injectable()
export class OnboardingService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  getTemplates() {
    return {
      industries: Object.values(INDUSTRY_ONBOARDING_TEMPLATES),
      roles: Object.entries(ROLE_PERMISSION_TEMPLATES).map(([name, info]) => ({
        name,
        ...info,
      })),
    };
  }

  async getOnboardingState(orgId: string) {
    return this.db.withTenantTx(orgId, async (client) => {
      const org = (
        await client.query<{
          id: string;
          legal_name: string;
          gstin: string | null;
          gstin_status: string;
          settings: Record<string, any>;
        }>(`SELECT id, legal_name, gstin, gstin_status, settings FROM organizations WHERE id = $1`, [orgId])
      ).rows[0];
      if (!org) throw new NotFoundException('Organization not found');

      const counts = (
        await client.query<{
          units_count: number;
          departments_count: number;
          workflows_count: number;
          materials_count: number;
          orders_count: number;
        }>(
          `SELECT
             (SELECT count(*)::int FROM manufacturing_units WHERE organization_id = $1) AS units_count,
             (SELECT count(*)::int FROM departments WHERE organization_id = $1) AS departments_count,
             (SELECT count(*)::int FROM production_workflows WHERE organization_id = $1) AS workflows_count,
             (SELECT count(*)::int FROM materials WHERE organization_id = $1) AS materials_count,
             (SELECT count(*)::int FROM orders WHERE organization_id = $1) AS orders_count`,
          [orgId],
        )
      ).rows[0];

      const settings = org.settings ?? {};
      const onboarding = settings.onboarding ?? {
        status: 'not_started',
        currentStep: 1,
        completedSteps: [],
        draft: null,
      };

      return {
        organization: {
          id: org.id,
          legalName: org.legal_name,
          gstin: org.gstin,
          gstinStatus: org.gstin_status,
        },
        onboarding,
        configuration: {
          companyProfile: settings.companyProfile ?? null,
          manufacturingProfile: settings.manufacturingProfile ?? null,
          factoryResources: settings.factoryResources ?? null,
          inventorySettings: settings.inventorySettings ?? null,
          businessConfig: settings.businessConfig ?? null,
          teamInvitations: settings.teamInvitations ?? [],
        },
        counts,
        templates: this.getTemplates(),
      };
    });
  }

  async saveDraft(orgId: string, userId: string, dto: SaveOnboardingDraftDto) {
    await this.db.withTenantTx(orgId, async (client) => {
      const org = (
        await client.query<{ id: string; settings: Record<string, any> }>(
          `SELECT id, settings FROM organizations WHERE id = $1 FOR UPDATE`,
          [orgId],
        )
      ).rows[0];
      if (!org) throw new NotFoundException('Organization not found');

      const prevSettings = org.settings ?? {};
      const prevOnboarding = prevSettings.onboarding ?? {
        status: 'in_progress',
        currentStep: 1,
        completedSteps: [],
        draft: {},
      };

      const nextDraft = {
        ...(prevOnboarding.draft ?? {}),
        ...(dto.companyProfile !== undefined ? { companyProfile: dto.companyProfile } : {}),
        ...(dto.manufacturingProfile !== undefined ? { manufacturingProfile: dto.manufacturingProfile } : {}),
        ...(dto.workflowConfig !== undefined ? { workflowConfig: dto.workflowConfig } : {}),
        ...(dto.departmentsWorkforce !== undefined ? { departmentsWorkforce: dto.departmentsWorkforce } : {}),
        ...(dto.inventorySetup !== undefined ? { inventorySetup: dto.inventorySetup } : {}),
        ...(dto.businessConfig !== undefined ? { businessConfig: dto.businessConfig } : {}),
        ...(dto.teamSetup !== undefined ? { teamSetup: dto.teamSetup } : {}),
      };

      const nextStatus =
        prevOnboarding.status === 'completed' ? 'completed' : 'in_progress';

      const nextOnboarding = {
        ...prevOnboarding,
        status: nextStatus,
        currentStep: dto.currentStep ?? prevOnboarding.currentStep ?? 1,
        completedSteps: Array.isArray(dto.completedSteps)
          ? [...new Set(dto.completedSteps)].sort((a, b) => a - b)
          : prevOnboarding.completedSteps ?? [],
        updatedAt: new Date().toISOString(),
        draft: nextDraft,
      };

      const updatedSettings = {
        ...prevSettings,
        onboarding: nextOnboarding,
      };

      await client.query(`UPDATE organizations SET settings = $2::jsonb WHERE id = $1`, [
        orgId,
        JSON.stringify(updatedSettings),
      ]);

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: userId,
        action: 'onboarding.draft_saved',
        resourceType: 'organization',
        resourceId: orgId,
        status: 'success',
        details: { currentStep: nextOnboarding.currentStep },
      });
    });

    return this.getOnboardingState(orgId);
  }

  async createAndInitialize(userId: string, dto: InitializeWorkspaceDto) {
    const existingOrgs = await this.db.query<{
      organization_id: string;
      legal_name: string;
    }>('SELECT * FROM user_organizations($1)', [userId]);

    if (dto.idempotencyKey) {
      for (const candidate of existingOrgs) {
        const match = await this.db.withTenantTx(candidate.organization_id, async (client) => {
          const row = (
            await client.query<{ id: string; settings: Record<string, any> }>(
              `SELECT id, settings FROM organizations WHERE id = $1`,
              [candidate.organization_id],
            )
          ).rows[0];
          return row?.settings?.onboarding?.idempotencyKey === dto.idempotencyKey ? row.id : null;
        });
        if (match) {
          return this.initializeExistingOrg(match, userId, dto);
        }
      }
    }

    const legalName = dto.companyProfile.legalName?.trim() || dto.companyProfile.companyName.trim();
    const gstin = dto.companyProfile.gstin?.trim() || dto.businessConfig?.gstin?.trim() || null;

    let orgId: string;
    try {
      const row = await this.db.one<{ id: string }>('SELECT create_org($1,$2,$3) AS id', [
        userId,
        legalName,
        gstin,
      ]);
      if (!row?.id) throw new Error('Organization creation failed');
      orgId = row.id;
    } catch (e: any) {
      if (e?.code === '23503') throw new UnauthorizedException();
      throw e;
    }

    await this.audit.log(orgId, {
      actorType: 'user',
      actorUserId: userId,
      action: 'organization.created',
      resourceType: 'organization',
      resourceId: orgId,
      status: 'success',
      details: { legalName, via: 'onboarding_wizard' },
    });

    return this.initializeExistingOrg(orgId, userId, dto);
  }

  async initializeExistingOrg(orgId: string, userId: string, dto: InitializeWorkspaceDto) {
    const initialized = await this.db.withTenantTx(orgId, async (client) => {
      await client.query(`SET CONSTRAINTS ALL DEFERRED`);

      const org = (
        await client.query<{ id: string; settings: Record<string, any> }>(
          `SELECT id, settings FROM organizations WHERE id = $1 FOR UPDATE`,
          [orgId],
        )
      ).rows[0];
      if (!org) throw new NotFoundException('Organization not found');

      const prevSettings = org.settings ?? {};
      if (
        dto.idempotencyKey &&
        prevSettings.onboarding?.status === 'completed' &&
        prevSettings.onboarding?.idempotencyKey === dto.idempotencyKey
      ) {
        return { idempotentReuse: true, organizationId: orgId };
      }

      const legalName = dto.companyProfile.legalName?.trim() || dto.companyProfile.companyName.trim();
      const gstin = dto.companyProfile.gstin?.trim() || dto.businessConfig?.gstin?.trim() || null;

      // 1. Upsert Manufacturing Units (Factory locations)
      const factories =
        dto.companyProfile.factoryAddresses && dto.companyProfile.factoryAddresses.length > 0
          ? dto.companyProfile.factoryAddresses
          : [
              {
                name: `${dto.companyProfile.companyName.trim()} - Main Plant`,
                code: 'UNIT-01',
                address:
                  dto.companyProfile.registeredAddress?.trim() ||
                  [dto.companyProfile.state, dto.companyProfile.country].filter(Boolean).join(', ') ||
                  'Primary Factory Location',
                isPrimary: true,
              },
            ];

      const unitMap = new Map<string, string>();
      let primaryUnitId: string | null = null;
      for (const fac of factories) {
        const uCode = normalizeCode(fac.code, 'UNIT');
        const uRow = (
          await client.query<{ id: string }>(
            `INSERT INTO manufacturing_units (organization_id, name, code, location, active)
             VALUES ($1, $2, $3, $4, true)
             ON CONFLICT (organization_id, code)
             DO UPDATE SET name = EXCLUDED.name, location = EXCLUDED.location, active = true, updated_at = now()
             RETURNING id`,
            [orgId, fac.name.trim(), uCode, fac.address.trim()],
          )
        ).rows[0];
        unitMap.set(uCode, uRow.id);
        if (fac.isPrimary || !primaryUnitId) primaryUnitId = uRow.id;
      }

      // 2. Upsert Departments
      const deptMap = new Map<string, string>();
      for (const dept of dto.departmentsWorkforce.departments) {
        const dCode = normalizeCode(dept.code, 'DEPT');
        const unitId = (dept.unitCode ? unitMap.get(normalizeCode(dept.unitCode)) : null) ?? primaryUnitId;
        const dRow = (
          await client.query<{ id: string }>(
            `INSERT INTO departments (organization_id, unit_id, name, code, daily_capacity_units, active)
             VALUES ($1, $2, $3, $4, $5, true)
             ON CONFLICT (organization_id, code)
             DO UPDATE SET unit_id = EXCLUDED.unit_id, name = EXCLUDED.name,
                           daily_capacity_units = EXCLUDED.daily_capacity_units, active = true, updated_at = now()
             RETURNING id`,
            [orgId, unitId, dept.name.trim(), dCode, dept.dailyCapacityUnits ?? 100],
          )
        ).rows[0];
        deptMap.set(dCode, dRow.id);
      }

      // 3. Ensure every department referenced in workflow stages exists or resolves cleanly
      const orderedStages = [...dto.workflowConfig.stages].sort((a, b) => a.position - b.position);
      for (const st of orderedStages) {
        if (st.departmentCode) {
          const dCode = normalizeCode(st.departmentCode, 'DEPT');
          if (!deptMap.has(dCode)) {
            const dRow = (
              await client.query<{ id: string }>(
                `INSERT INTO departments (organization_id, unit_id, name, code, daily_capacity_units, active)
                 VALUES ($1, $2, $3, $4, 100, true)
                 ON CONFLICT (organization_id, code)
                 DO UPDATE SET name = EXCLUDED.name, active = true, updated_at = now()
                 RETURNING id`,
                [orgId, primaryUnitId, st.departmentName?.trim() || dCode, dCode],
              )
            ).rows[0];
            deptMap.set(dCode, dRow.id);
          }
        }
      }

      // 4. Upsert Configurable Production Workflow + Stages + Dependencies idempotently
      const wfRow = (
        await client.query<{ id: string }>(
          `INSERT INTO production_workflows (organization_id, name, industry, description, is_default, active)
           VALUES ($1, $2, $3, $4, true, true)
           ON CONFLICT (organization_id, name)
           DO UPDATE SET industry = EXCLUDED.industry, description = EXCLUDED.description,
                         is_default = true, active = true, updated_at = now()
           RETURNING id`,
          [
            orgId,
            dto.workflowConfig.name.trim(),
            dto.workflowConfig.industry?.trim() || dto.manufacturingProfile.industryKey?.trim() || 'custom',
            dto.workflowConfig.description?.trim() ?? null,
          ],
        )
      ).rows[0];

      const batchCheck = (
        await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM production_batches WHERE organization_id = $1 AND workflow_id = $2`,
          [orgId, wfRow.id],
        )
      ).rows[0];

      const stageIdsInOrder: Array<{ id: string; code: string; needsQc: boolean; requiresApproval: boolean }> = [];
      const stageApprovalPolicies: Record<string, boolean> = {};

      if ((batchCheck?.cnt ?? 0) === 0) {
        await client.query(`DELETE FROM stage_dependencies WHERE organization_id = $1 AND workflow_id = $2`, [
          orgId,
          wfRow.id,
        ]);
        await client.query(`DELETE FROM production_workflow_stages WHERE organization_id = $1 AND workflow_id = $2`, [
          orgId,
          wfRow.id,
        ]);
      }

      for (let i = 0; i < orderedStages.length; i++) {
        const st = orderedStages[i];
        const stCode = normalizeCode(st.code, `STG${i + 1}`);
        const deptId = st.departmentCode ? (deptMap.get(normalizeCode(st.departmentCode)) ?? null) : null;
        const pos = i + 1;
        const sRow = (
          await client.query<{ id: string }>(
            `INSERT INTO production_workflow_stages (
               organization_id, workflow_id, department_id, name, code, position, required, needs_qc, sla_hours, active
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true)
             ON CONFLICT (workflow_id, code)
             DO UPDATE SET department_id = EXCLUDED.department_id, name = EXCLUDED.name, position = EXCLUDED.position,
                           required = EXCLUDED.required, needs_qc = EXCLUDED.needs_qc, sla_hours = EXCLUDED.sla_hours,
                           active = true, updated_at = now()
             RETURNING id`,
            [
              orgId,
              wfRow.id,
              deptId,
              st.name.trim(),
              stCode,
              pos,
              st.required ?? true,
              st.needsQc ?? false,
              st.slaHours ?? 24,
            ],
          )
        ).rows[0];
        stageApprovalPolicies[stCode] = Boolean(st.requiresApproval);
        stageIdsInOrder.push({
          id: sRow.id,
          code: stCode,
          needsQc: Boolean(st.needsQc),
          requiresApproval: Boolean(st.requiresApproval),
        });
      }

      if ((batchCheck?.cnt ?? 0) === 0) {
        for (let i = 1; i < stageIdsInOrder.length; i++) {
          const prev = stageIdsInOrder[i - 1];
          const curr = stageIdsInOrder[i];
          const depType = prev.needsQc ? 'qc_gate' : 'finish_to_start';
          await client.query(
            `INSERT INTO stage_dependencies (organization_id, workflow_id, stage_id, depends_on_stage_id, dependency_type)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (workflow_id, stage_id, depends_on_stage_id) DO NOTHING`,
            [orgId, wfRow.id, curr.id, prev.id, depType],
          );
        }
      }

      // 5. Upsert Materials & Optional Initial Stock without double-crediting retries
      const storageLocationsBySku: Record<string, string> = {};
      for (const mat of dto.inventorySetup?.materials ?? []) {
        const sku = normalizeCode(mat.sku, 'MAT');
        const mRow = (
          await client.query<{ id: string }>(
            `INSERT INTO materials (
               organization_id, sku, name, category, unit_of_measurement,
               reorder_level, default_supplier_name, default_supplier_contact, lead_time_days
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (organization_id, sku)
             DO UPDATE SET name = EXCLUDED.name, category = EXCLUDED.category,
                           unit_of_measurement = EXCLUDED.unit_of_measurement,
                           reorder_level = EXCLUDED.reorder_level,
                           default_supplier_name = EXCLUDED.default_supplier_name,
                           default_supplier_contact = EXCLUDED.default_supplier_contact,
                           lead_time_days = EXCLUDED.lead_time_days,
                           updated_at = now()
             RETURNING id`,
            [
              orgId,
              sku,
              mat.name.trim(),
              mat.category.trim(),
              mat.unitOfMeasurement.trim(),
              mat.minimumThreshold ?? 0,
              mat.supplierName?.trim() ?? null,
              mat.supplierContact?.trim() ?? null,
              mat.leadTimeDays ?? null,
            ],
          )
        ).rows[0];

        if (mat.storageLocation?.trim()) {
          storageLocationsBySku[sku] = mat.storageLocation.trim();
        }

        const existingInv = (
          await client.query<{ id: string }>(
            `SELECT id FROM inventory_items
             WHERE organization_id = $1 AND material_id = $2 AND unit_id IS NOT DISTINCT FROM $3`,
            [orgId, mRow.id, primaryUnitId],
          )
        ).rows[0];

        if (!existingInv) {
          const initialQty = mat.currentStock ?? 0;
          const invRow = (
            await client.query<{ id: string }>(
              `INSERT INTO inventory_items (organization_id, material_id, unit_id, available_quantity, reorder_level)
               VALUES ($1, $2, $3, $4, $5)
               RETURNING id`,
              [orgId, mRow.id, primaryUnitId, initialQty, mat.minimumThreshold ?? 0],
            )
          ).rows[0];

          if (initialQty > 0) {
            await client.query(
              `INSERT INTO inventory_movements (
                 organization_id, material_id, inventory_item_id, movement_type, quantity_delta, reference_note, created_by_user_id
               ) VALUES ($1, $2, $3, 'adjustment', $4, 'Onboarding opening stock balance', $5)`,
              [orgId, mRow.id, invRow.id, initialQty, userId],
            );
          }
        } else {
          await client.query(
            `UPDATE inventory_items SET reorder_level = $3, updated_at = now()
             WHERE organization_id = $1 AND id = $2`,
            [orgId, existingInv.id, mat.minimumThreshold ?? 0],
          );
        }
      }

      // 6. Seed standard manufacturing roles & handle team invitations safely
      await this.ensureStandardRolesInTx(client, orgId);
      const teamResults: any[] = [];
      for (const inv of dto.teamSetup?.invites ?? []) {
        const res = await this.assignOrQueueMemberInTx(client, orgId, userId, inv);
        teamResults.push(res);
      }

      // 7. Save full structured configuration + completed onboarding status onto organizations
      const nextSettings = {
        ...prevSettings,
        companyProfile: {
          ...dto.companyProfile,
          legalName,
          gstin,
        },
        manufacturingProfile: dto.manufacturingProfile,
        defaultWorkflowId: wfRow.id,
        workflowPolicies: {
          ...(prevSettings.workflowPolicies ?? {}),
          [wfRow.id]: stageApprovalPolicies,
        },
        factoryResources: {
          departments: dto.departmentsWorkforce.departments,
          machines: dto.departmentsWorkforce.machines ?? [],
          shifts: dto.departmentsWorkforce.shifts ?? [],
          workingDays: dto.departmentsWorkforce.workingDays ?? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
          workingHoursPerDay: dto.departmentsWorkforce.workingHoursPerDay ?? 8,
        },
        inventorySettings: {
          categories: dto.inventorySetup?.categories ?? [],
          storageLocationsBySku,
        },
        businessConfig: dto.businessConfig ?? {
          defaultCurrency: 'INR',
          taxSystem: gstin ? 'GST' : 'None',
          invoicePrefix: 'INV-',
          paymentTermsDays: 30,
          acceptedPaymentMethods: ['Bank Transfer'],
          orderNumberFormat: 'ORD-{YYYY}-{SEQ}',
        },
        teamInvitations: teamResults,
        onboarding: {
          status: 'completed',
          currentStep: 9,
          completedSteps: [1, 2, 3, 4, 5, 6, 7, 8, 9],
          completedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          idempotencyKey: dto.idempotencyKey ?? null,
          draft: {
            companyProfile: dto.companyProfile,
            manufacturingProfile: dto.manufacturingProfile,
            workflowConfig: dto.workflowConfig,
            departmentsWorkforce: dto.departmentsWorkforce,
            inventorySetup: dto.inventorySetup ?? { categories: [], materials: [] },
            businessConfig: dto.businessConfig ?? {},
            teamSetup: { invites: dto.teamSetup?.invites ?? [] },
          },
        },
      };

      await client.query(
        `UPDATE organizations
         SET legal_name = $2,
             gstin = $3,
             settings = $4::jsonb
         WHERE id = $1`,
        [orgId, legalName, gstin, JSON.stringify(nextSettings)],
      );

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: userId,
        action: 'workspace.onboarded',
        resourceType: 'organization',
        resourceId: orgId,
        status: 'success',
        details: {
          companyName: dto.companyProfile.companyName,
          industry: dto.manufacturingProfile.industryKey ?? dto.companyProfile.industry,
          workflowId: wfRow.id,
          stagesCount: orderedStages.length,
          departmentsCount: dto.departmentsWorkforce.departments.length,
          materialsConfigured: (dto.inventorySetup?.materials ?? []).length,
        },
      });

      return { idempotentReuse: false, organizationId: orgId, workflowId: wfRow.id };
    });

    const state = await this.getOnboardingState(orgId);
    return { ...initialized, state };
  }

  private async ensureStandardRolesInTx(client: PoolClient, orgId: string) {
    for (const [roleName, tpl] of Object.entries(ROLE_PERMISSION_TEMPLATES)) {
      const roleRow = (
        await client.query<{ id: string }>(
          `INSERT INTO roles (organization_id, name)
           VALUES ($1, $2)
           ON CONFLICT (organization_id, name) DO UPDATE SET name = EXCLUDED.name
           RETURNING id`,
          [orgId, roleName],
        )
      ).rows[0];
      for (const perm of tpl.permissions) {
        await client.query(
          `INSERT INTO role_permissions (organization_id, role_id, permission)
           VALUES ($1, $2, $3)
           ON CONFLICT (organization_id, role_id, permission) DO NOTHING`,
          [orgId, roleRow.id, perm],
        );
      }
    }
  }

  private async assignOrQueueMemberInTx(
    client: PoolClient,
    orgId: string,
    invitedByUserId: string,
    inv: TeamInviteInputDto,
  ) {
    const email = inv.email.trim().toLowerCase();
    const roleName = ROLE_PERMISSION_TEMPLATES[inv.roleName]?.label ?? inv.roleName.trim();
    const roleRow = (
      await client.query<{ id: string }>(`SELECT id FROM roles WHERE organization_id = $1 AND name = $2`, [
        orgId,
        roleName,
      ])
    ).rows[0];
    if (!roleRow) {
      throw new BadRequestException(`Unknown role '${inv.roleName}'`);
    }

    const existingUser = (
      await client.query<{ id: string }>(`SELECT id FROM auth_user($1)`, [email])
    ).rows[0];

    if (existingUser?.id) {
      await client.query(
        `INSERT INTO memberships (organization_id, user_id, active)
         VALUES ($1, $2, true)
         ON CONFLICT (organization_id, user_id) DO UPDATE SET active = true`,
        [orgId, existingUser.id],
      );
      await client.query(
        `INSERT INTO member_roles (organization_id, user_id, role_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (organization_id, user_id, role_id) DO NOTHING`,
        [orgId, existingUser.id, roleRow.id],
      );
      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: invitedByUserId,
        action: 'team.member_added',
        resourceType: 'membership',
        resourceId: existingUser.id,
        status: 'success',
        details: { email, roleName },
      });
      return {
        email,
        fullName: inv.fullName?.trim() || null,
        roleName,
        userId: existingUser.id,
        status: 'active' as const,
        updatedAt: new Date().toISOString(),
      };
    }

    await this.audit.logInTx(client, orgId, {
      actorType: 'user',
      actorUserId: invitedByUserId,
      action: 'team.invitation_queued',
      resourceType: 'organization',
      resourceId: orgId,
      status: 'pending_approval',
      details: { email, roleName, reason: 'User has not registered an account yet' },
    });
    return {
      email,
      fullName: inv.fullName?.trim() || null,
      roleName,
      userId: null,
      status: 'pending_registration' as const,
      updatedAt: new Date().toISOString(),
    };
  }

  private async listTeamInTx(client: PoolClient, orgId: string) {
    await this.ensureStandardRolesInTx(client, orgId);
    const roles = (
      await client.query<{ id: string; name: string; permissions: string[] }>(
        `SELECT r.id, r.name,
                COALESCE(array_agg(rp.permission ORDER BY rp.permission) FILTER (WHERE rp.permission IS NOT NULL), ARRAY[]::text[]) AS permissions
         FROM roles r
         LEFT JOIN role_permissions rp ON rp.organization_id = r.organization_id AND rp.role_id = r.id
         WHERE r.organization_id = $1
         GROUP BY r.id, r.name
         ORDER BY r.name ASC`,
        [orgId],
      )
    ).rows;

    const members = (
      await client.query<{ user_id: string; email: string; active: boolean; roles: string[] }>(
        `SELECT m.user_id,
                (SELECT au.email FROM auth_user_by_id(m.user_id) au LIMIT 1) AS email,
                m.active,
                COALESCE(array_agg(DISTINCT r.name) FILTER (WHERE r.name IS NOT NULL), ARRAY[]::text[]) AS roles
         FROM memberships m
         LEFT JOIN member_roles mr ON mr.organization_id = m.organization_id AND mr.user_id = m.user_id
         LEFT JOIN roles r ON r.organization_id = mr.organization_id AND r.id = mr.role_id
         WHERE m.organization_id = $1
         GROUP BY m.user_id, m.active`,
        [orgId],
      )
    ).rows;

    const org = (
      await client.query<{ settings: Record<string, any> }>(`SELECT settings FROM organizations WHERE id = $1`, [orgId])
    ).rows[0];

    return {
      members,
      roles,
      pendingInvitations: (org?.settings?.teamInvitations ?? []).filter((i: any) => i.status !== 'active'),
    };
  }

  async listTeam(orgId: string) {
    return this.db.withTenantTx(orgId, (client) => this.listTeamInTx(client, orgId));
  }

  async inviteMember(orgId: string, callerUserId: string, dto: TeamInviteInputDto) {
    return this.db.withTenantTx(orgId, async (client) => {
      await this.ensureStandardRolesInTx(client, orgId);
      const result = await this.assignOrQueueMemberInTx(client, orgId, callerUserId, dto);

      const org = (
        await client.query<{ settings: Record<string, any> }>(
          `SELECT settings FROM organizations WHERE id = $1 FOR UPDATE`,
          [orgId],
        )
      ).rows[0];
      const settings = org?.settings ?? {};
      const existingList: any[] = Array.isArray(settings.teamInvitations) ? settings.teamInvitations : [];
      const nextList = [...existingList.filter((i) => i.email !== result.email), result];
      await client.query(`UPDATE organizations SET settings = $2::jsonb WHERE id = $1`, [
        orgId,
        JSON.stringify({ ...settings, teamInvitations: nextList }),
      ]);

      return { invitation: result, team: await this.listTeamInTx(client, orgId) };
    });
  }
}
