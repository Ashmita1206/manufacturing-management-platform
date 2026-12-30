import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { Need } from '../common/decorators/require-perm.decorator';
import { AuthGuard } from '../common/guards/auth.guard';
import { DatabaseService } from '../database/database.service';
import {
  CreateProductionWorkflowDto,
  CreateStageDependencyDto,
  LegacyStageDto,
  LegacyWorkflowDto,
  ProductionStageInputDto,
  ReorderStagesDto,
  UpdateProductionStageDto,
} from './workflows.dto';

@Controller('organizations/:org')
@UseGuards(AuthGuard)
export class WorkflowsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  // Legacy endpoints preserved for Phase 1A compatibility
  @Get('workflows')
  @Need('workflows.read')
  listLegacy(@Param('org') orgId: string) {
    return this.db.tenant(
      orgId,
      `SELECT w.id, w.name, coalesce(json_agg(s ORDER BY s.position) FILTER (WHERE s.id IS NOT NULL),'[]') AS stages
       FROM workflows w
       LEFT JOIN workflow_stages s ON s.organization_id = w.organization_id AND s.workflow_id = w.id
       GROUP BY w.organization_id, w.id`,
    );
  }

  @Post('workflows')
  @Need('workflows.manage')
  async addLegacy(@Param('org') orgId: string, @Body() b: LegacyWorkflowDto) {
    return (
      await this.db.tenant(orgId, 'INSERT INTO workflows(organization_id,name) VALUES($1,$2) RETURNING id', [
        orgId,
        b.name.trim(),
      ])
    )[0];
  }

  @Post('workflows/:wf/stages')
  @Need('workflows.manage')
  async stageLegacy(
    @Param('org') orgId: string,
    @Param('wf', ParseUUIDPipe) wfId: string,
    @Body() b: LegacyStageDto,
  ) {
    return (
      await this.db.tenant(
        orgId,
        'INSERT INTO workflow_stages(organization_id,workflow_id,name,position,required,needs_qc) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
        [orgId, wfId, b.name.trim(), b.position, b.required ?? true, b.needsQc ?? false],
      )
    )[0];
  }

  // Configurable manufacturing workflows (0003_manufacturing_core)
  @Get('production-workflows')
  @Need('workflows.read')
  async listProductionWorkflows(@Param('org') orgId: string) {
    return this.db.withTenantTx(orgId, async (client) => {
      const workflows = (
        await client.query(
          `SELECT id, name, industry, description, is_default, active, created_at, updated_at
           FROM production_workflows
           ORDER BY is_default DESC, name ASC`,
        )
      ).rows;

      const stages = (
        await client.query(
          `SELECT s.*, d.name AS department_name, d.code AS department_code
           FROM production_workflow_stages s
           LEFT JOIN departments d ON d.organization_id = s.organization_id AND d.id = s.department_id
           ORDER BY s.workflow_id, s.position ASC`,
        )
      ).rows;

      const deps = (
        await client.query(
          `SELECT id, workflow_id, stage_id, depends_on_stage_id, dependency_type
           FROM stage_dependencies`,
        )
      ).rows;

      return workflows.map((wf) => ({
        ...wf,
        stages: stages.filter((s) => s.workflow_id === wf.id),
        dependencies: deps.filter((d) => d.workflow_id === wf.id),
      }));
    });
  }

  @Post('production-workflows')
  @Need('workflows.manage')
  async createProductionWorkflow(
    @Param('org') orgId: string,
    @Req() r: any,
    @Body() b: CreateProductionWorkflowDto,
  ) {
    return this.db.withTenantTx(orgId, async (client) => {
      if (b.isDefault) {
        await client.query(
          `UPDATE production_workflows SET is_default = false, updated_at = now() WHERE organization_id = $1`,
          [orgId],
        );
      }

      const wf = (
        await client.query(
          `INSERT INTO production_workflows (organization_id, name, industry, description, is_default)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING *`,
          [
            orgId,
            b.name.trim(),
            b.industry?.trim() || 'apparel',
            b.description?.trim() ?? null,
            b.isDefault ?? false,
          ],
        )
      ).rows[0];

      const insertedStages = [];
      if (b.stages?.length) {
        for (const st of b.stages) {
          const row = (
            await client.query(
              `INSERT INTO production_workflow_stages
                 (organization_id, workflow_id, department_id, name, code, position, required, needs_qc, sla_hours)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
               RETURNING *`,
              [
                orgId,
                wf.id,
                st.departmentId ?? null,
                st.name.trim(),
                st.code.trim().toUpperCase(),
                st.position,
                st.required ?? true,
                st.needsQc ?? false,
                st.slaHours ?? 24,
              ],
            )
          ).rows[0];
          insertedStages.push(row);
        }
      }

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: r.userId,
        action: 'production_workflow.created',
        resourceType: 'production_workflow',
        resourceId: wf.id,
        status: 'success',
        details: { name: wf.name, stageCount: insertedStages.length },
      });

      return { ...wf, stages: insertedStages };
    });
  }

  @Post('production-workflows/:wf/stages')
  @Need('workflows.manage')
  async addProductionStage(
    @Param('org') orgId: string,
    @Param('wf', ParseUUIDPipe) wfId: string,
    @Req() r: any,
    @Body() b: ProductionStageInputDto,
  ) {
    return this.db.withTenantTx(orgId, async (client) => {
      const row = (
        await client.query(
          `INSERT INTO production_workflow_stages
             (organization_id, workflow_id, department_id, name, code, position, required, needs_qc, sla_hours)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING *`,
          [
            orgId,
            wfId,
            b.departmentId ?? null,
            b.name.trim(),
            b.code.trim().toUpperCase(),
            b.position,
            b.required ?? true,
            b.needsQc ?? false,
            b.slaHours ?? 24,
          ],
        )
      ).rows[0];

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: r.userId,
        action: 'production_stage.created',
        resourceType: 'production_workflow_stage',
        resourceId: row.id,
        status: 'success',
        details: { workflowId: wfId, code: row.code, position: row.position },
      });
      return row;
    });
  }

  @Patch('production-workflows/:wf/stages/:stage')
  @Need('workflows.manage')
  async updateProductionStage(
    @Param('org') orgId: string,
    @Param('wf', ParseUUIDPipe) wfId: string,
    @Param('stage', ParseUUIDPipe) stageId: string,
    @Req() r: any,
    @Body() b: UpdateProductionStageDto,
  ) {
    return this.db.withTenantTx(orgId, async (client) => {
      const existing = (
        await client.query(
          `SELECT * FROM production_workflow_stages WHERE organization_id = $1 AND workflow_id = $2 AND id = $3`,
          [orgId, wfId, stageId],
        )
      ).rows[0];
      if (!existing) throw new NotFoundException('Workflow stage not found');

      const updated = (
        await client.query(
          `UPDATE production_workflow_stages
           SET name = COALESCE($4, name),
               department_id = CASE WHEN $5::boolean THEN $6 ELSE department_id END,
               required = COALESCE($7, required),
               needs_qc = COALESCE($8, needs_qc),
               sla_hours = COALESCE($9, sla_hours),
               active = COALESCE($10, active),
               updated_at = now()
           WHERE organization_id = $1 AND workflow_id = $2 AND id = $3
           RETURNING *`,
          [
            orgId,
            wfId,
            stageId,
            b.name?.trim() ?? null,
            b.departmentId !== undefined,
            b.departmentId ?? null,
            b.required ?? null,
            b.needsQc ?? null,
            b.slaHours ?? null,
            b.active ?? null,
          ],
        )
      ).rows[0];

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: r.userId,
        action: 'production_stage.updated',
        resourceType: 'production_workflow_stage',
        resourceId: stageId,
        status: 'success',
        details: { changes: b },
      });
      return updated;
    });
  }

  @Post('production-workflows/:wf/stages/reorder')
  @Need('workflows.manage')
  async reorderProductionStages(
    @Param('org') orgId: string,
    @Param('wf', ParseUUIDPipe) wfId: string,
    @Req() r: any,
    @Body() b: ReorderStagesDto,
  ) {
    const uniqueIds = new Set(b.stageIds);
    if (uniqueIds.size !== b.stageIds.length) {
      throw new BadRequestException('Duplicate stage IDs in reorder payload');
    }

    return this.db.withTenantTx(orgId, async (client) => {
      const existing = (
        await client.query<{ id: string }>(
          `SELECT id FROM production_workflow_stages WHERE organization_id = $1 AND workflow_id = $2 ORDER BY position ASC`,
          [orgId, wfId],
        )
      ).rows;
      if (existing.length === 0) throw new NotFoundException('Production workflow has no stages');
      if (existing.length !== b.stageIds.length || existing.some((s) => !uniqueIds.has(s.id))) {
        throw new BadRequestException('stageIds must contain every stage of the workflow exactly once');
      }

      await client.query('SET CONSTRAINTS production_workflow_stages_workflow_id_position_key DEFERRED');
      for (let i = 0; i < b.stageIds.length; i++) {
        await client.query(
          `UPDATE production_workflow_stages
           SET position = $4, updated_at = now()
           WHERE organization_id = $1 AND workflow_id = $2 AND id = $3`,
          [orgId, wfId, b.stageIds[i], i + 1],
        );
      }

      const updated = (
        await client.query(
          `SELECT * FROM production_workflow_stages WHERE organization_id = $1 AND workflow_id = $2 ORDER BY position ASC`,
          [orgId, wfId],
        )
      ).rows;

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: r.userId,
        action: 'production_stages.reordered',
        resourceType: 'production_workflow',
        resourceId: wfId,
        status: 'success',
        details: { stageIds: b.stageIds },
      });
      return updated;
    });
  }

  @Post('production-workflows/:wf/dependencies')
  @Need('workflows.manage')
  async addDependency(
    @Param('org') orgId: string,
    @Param('wf', ParseUUIDPipe) wfId: string,
    @Req() r: any,
    @Body() b: CreateStageDependencyDto,
  ) {
    if (b.stageId === b.dependsOnStageId) {
      throw new BadRequestException('A stage cannot depend on itself');
    }

    return this.db.withTenantTx(orgId, async (client) => {
      // Prevent dependency cycles in the workflow DAG
      const existingDeps = (
        await client.query<{ stage_id: string; depends_on_stage_id: string }>(
          `SELECT stage_id, depends_on_stage_id FROM stage_dependencies WHERE organization_id = $1 AND workflow_id = $2`,
          [orgId, wfId],
        )
      ).rows;

      const adj = new Map<string, string[]>();
      for (const d of existingDeps) {
        const list = adj.get(d.stage_id) ?? [];
        list.push(d.depends_on_stage_id);
        adj.set(d.stage_id, list);
      }
      const list = adj.get(b.stageId) ?? [];
      list.push(b.dependsOnStageId);
      adj.set(b.stageId, list);

      const visited = new Set<string>();
      const stack = [b.dependsOnStageId];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (cur === b.stageId) {
          throw new BadRequestException('Circular stage dependency is not allowed');
        }
        if (visited.has(cur)) continue;
        visited.add(cur);
        for (const nxt of adj.get(cur) ?? []) stack.push(nxt);
      }

      const row = (
        await client.query(
          `INSERT INTO stage_dependencies (organization_id, workflow_id, stage_id, depends_on_stage_id, dependency_type)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING *`,
          [orgId, wfId, b.stageId, b.dependsOnStageId, b.dependencyType ?? 'finish_to_start'],
        )
      ).rows[0];

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: r.userId,
        action: 'stage_dependency.created',
        resourceType: 'stage_dependency',
        resourceId: row.id,
        status: 'success',
        details: { workflowId: wfId, stageId: b.stageId, dependsOnStageId: b.dependsOnStageId },
      });
      return row;
    });
  }

  @Delete('production-workflows/:wf/dependencies/:depId')
  @Need('workflows.manage')
  async removeDependency(
    @Param('org') orgId: string,
    @Param('wf', ParseUUIDPipe) wfId: string,
    @Param('depId', ParseUUIDPipe) depId: string,
    @Req() r: any,
  ) {
    return this.db.withTenantTx(orgId, async (client) => {
      const deleted = (
        await client.query(
          `DELETE FROM stage_dependencies WHERE organization_id = $1 AND workflow_id = $2 AND id = $3 RETURNING id`,
          [orgId, wfId, depId],
        )
      ).rows[0];
      if (!deleted) throw new NotFoundException('Dependency not found');

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: r.userId,
        action: 'stage_dependency.deleted',
        resourceType: 'stage_dependency',
        resourceId: depId,
        status: 'success',
      });
      return { deleted: true, id: depId };
    });
  }
}
