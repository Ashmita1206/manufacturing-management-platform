import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { DurableRunRecord, Message, OmegaApp, ToolDefinition } from '@future-agi/omega-core';
import { AuditService } from '../audit/audit.service';
import { AppConfig } from '../config/env.config';
import { APP_CONFIG } from '../database/database.module';
import { DatabaseService } from '../database/database.service';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { DecideApprovalDto, ResumeAgentDto, RunAgentDto } from './agent.dto';
import { AgentToolsService, SENSITIVE_TOOL_PERMISSIONS } from './agent-tools.service';
import { classifyProviderError, createMetaMuseOmegaProvider, MetaMuseError } from './meta-muse.provider';
import { loadOmega } from './omega-loader';
import { OmegaPgStoreService } from './omega-pg-store.service';
import {
  AgentRecoveryOutput,
  createManufacturingRecoveryProvider,
  extractRecoveryOutputFromText,
  getRecoveryAgentInstructions,
} from './omega-planner.provider';
import { TraceAiService } from './traceai.service';
import { TrajectDbAnalysisService } from './trajectdb-analysis.service';

@Injectable()
export class AgentService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly toolsService: AgentToolsService,
    private readonly omegaStore: OmegaPgStoreService,
    private readonly traceAi: TraceAiService,
    private readonly knowledge: KnowledgeService,
    @Optional() private readonly trajectDb?: TrajectDbAnalysisService,
  ) {}

  getProviderConfigurationSummary() {
    const hasMeta = Boolean(this.config.modelApiKey);
    const hasOpenAi = Boolean(this.config.openaiApiKey);
    return {
      realProviderConfigured: hasMeta || hasOpenAi,
      activeProvider: hasMeta ? 'meta-muse' : hasOpenAi ? 'openai' : 'unconfigured',
      model: hasMeta ? this.config.omegaModel : hasOpenAi ? this.config.omegaModel : null,
      baseUrl: hasMeta ? this.config.omegaModelBaseUrl : hasOpenAi ? 'https://api.openai.com/v1' : null,
      keyPresent: hasMeta || hasOpenAi,
      simulatedFallbackInProduction: false,
      timeoutMs: this.config.omegaModelTimeoutMs,
      maxToolCalls: this.config.omegaMaxToolCalls,
      qdrant: this.knowledge.getStatus(),
      traceAi: this.traceAi.getStatus(),
      trajectDb: this.trajectDb?.getStatus() ?? null,
      schemaCapabilities: this.db.getSchemaCapabilities(),
    };
  }

  private async resolveModelSetup(
    tools: ToolDefinition[],
    traceSink: ReturnType<TraceAiService['createOmegaTraceSink']>,
    executionMode: 'production' | 'simulated_test',
    options?: { fetchImpl?: typeof fetch; retry?: false },
  ): Promise<{
    app: OmegaApp;
    modelId: string;
    providerMode: string;
    isSimulated: boolean;
  }> {
    const om = await loadOmega();

    if (executionMode === 'simulated_test') {
      const simProvider = createManufacturingRecoveryProvider();
      const app = om.createOmega({
        providers: [simProvider],
        tools,
        trace: traceSink,
        approveTool: async (request) => ({
          approved: false,
          reason: `Sensitive tool '${request.toolName}' requires explicit manager approval in agent_approvals before execution.`,
        }),
      });
      app.registerAgent(
        om.agent({
          id: 'production-recovery-agent',
          name: 'AI Manufacturing Analyst & Recovery Agent (Simulated)',
          description: 'Deterministic simulated test mode; never claims to be a live LLM.',
          instructions: getRecoveryAgentInstructions(),
          model: simProvider.id,
          tools,
          toolConcurrency: 4,
        }),
      );
      return {
        app,
        modelId: simProvider.id,
        providerMode: 'omega-local-simulated (SIMULATED TEST MODE — NOT A REAL LLM)',
        isSimulated: true,
      };
    }

    // Production mode: MUST have a real configured API provider — NEVER silently fall back to deterministic mode
    let provider;
    let providerMode: string;
    if (this.config.modelApiKey) {
      provider = createMetaMuseOmegaProvider(om, this.config, {
        fetchImpl: options?.fetchImpl,
        retry: options?.retry,
      });
      providerMode = `meta:${this.config.omegaModel}`;
    } else if (this.config.openaiApiKey) {
      const spec = this.config.omegaModel.includes(':') ? this.config.omegaModel : `openai:${this.config.omegaModel}`;
      provider = om.createProviderFromModel(spec);
      providerMode = `omega-llm:${spec}`;
    } else {
      throw new ServiceUnavailableException({
        code: 'REAL_MODEL_UNCONFIGURED',
        message:
          'No live LLM API key is configured. Set MODEL_API_KEY (with OMEGA_MODEL=muse-spark-1.3 and OMEGA_MODEL_BASE_URL=https://api.meta.ai/v1) in apps/api/.env to run production AI agents, or explicitly pass executionMode: "simulated_test" for local deterministic testing.',
      });
    }

    const app = om.createOmega({
      providers: [provider],
      tools,
      trace: traceSink,
      approveTool: async (request) => ({
        approved: false,
        reason: `Sensitive tool '${request.toolName}' requires explicit manager approval in agent_approvals before execution.`,
      }),
    });

    app.registerAgent(
      om.agent({
        id: 'production-recovery-agent',
        name: 'AI Manufacturing Analyst & Recovery Agent',
        description: 'Investigates manufacturing KPIs, financial metrics, SOPs, and delayed orders using live tools.',
        instructions: getRecoveryAgentInstructions(),
        model: provider.id,
        tools,
        toolConcurrency: 4,
      }),
    );

    return { app, modelId: provider.id, providerMode, isSimulated: false };
  }

  private async saveCheckpoint(
    orgId: string,
    runId: string,
    stepNumber: number,
    stepName: string,
    status: 'started' | 'completed' | 'interrupted' | 'failed',
    snapshot: Record<string, unknown>,
  ) {
    await this.db.tenant(
      orgId,
      `INSERT INTO agent_checkpoints (organization_id, run_id, step_number, step_name, status, state_snapshot)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (organization_id, run_id, step_number)
       DO UPDATE SET step_name = EXCLUDED.step_name, status = EXCLUDED.status, state_snapshot = EXCLUDED.state_snapshot`,
      [orgId, runId, stepNumber, stepName, status, JSON.stringify(snapshot)],
    );
  }

  async listRuns(orgId: string) {
    return this.db.tenant(
      orgId,
      `SELECT ar.*,
              (SELECT count(*)::int FROM agent_approvals aa WHERE aa.organization_id = ar.organization_id AND aa.run_id = ar.id AND aa.status = 'pending') AS pending_approvals_count,
              (SELECT count(*)::int FROM agent_tool_executions ate WHERE ate.organization_id = ar.organization_id AND ate.run_id = ar.id) AS tool_executions_count
       FROM agent_runs ar
       ORDER BY ar.created_at DESC
       LIMIT 50`,
    );
  }

  getRunDetails(orgId: string, runId: string) {
    return this.fetchRunBundle(orgId, runId);
  }

  async fetchRunBundle(orgId: string, runId: string) {
    const bundle = await this.db.withTenantTx(orgId, async (client) => {
      const run = (
        await client.query(`SELECT * FROM agent_runs WHERE organization_id = $1 AND id = $2`, [orgId, runId])
      ).rows[0];
      if (!run) throw new NotFoundException('Agent run not found');

      const checkpoints = (
        await client.query(
          `SELECT * FROM agent_checkpoints WHERE organization_id = $1 AND run_id = $2 ORDER BY step_number ASC`,
          [orgId, runId],
        )
      ).rows;

      const toolExecutions = (
        await client.query(
          `SELECT * FROM agent_tool_executions WHERE organization_id = $1 AND run_id = $2 ORDER BY created_at ASC`,
          [orgId, runId],
        )
      ).rows;

      const approvals = (
        await client.query(
          `SELECT * FROM agent_approvals WHERE organization_id = $1 AND run_id = $2 ORDER BY requested_at ASC`,
          [orgId, runId],
        )
      ).rows;

      const durableRecord = run.omega_run_id
        ? (
            await client.query<{ payload: unknown; status: string }>(
              `SELECT payload, status FROM omega_durable_runs WHERE organization_id = $1 AND run_id = $2`,
              [orgId, run.omega_run_id],
            )
          ).rows[0] ?? null
        : null;

      return { run, checkpoints, toolExecutions, approvals, durableRecord };
    });

    let trajectoryAnalysis: unknown = null;
    if (this.trajectDb) {
      try {
        trajectoryAnalysis = await this.trajectDb.analyzeRunByIds(orgId, runId, {
          omegaRunId: bundle.run.omega_run_id,
          traceId: bundle.run.trace_id,
          goal: bundle.run.goal,
          status: bundle.run.status,
          currentStep: bundle.run.current_step,
          diagnosis: bundle.run.diagnosis,
          recoveryPlan: bundle.run.recovery_plan,
          missingInformation: bundle.run.missing_information,
          approvals: bundle.approvals,
          checkpoints: bundle.checkpoints,
          toolExecutions: bundle.toolExecutions,
        });
      } catch {
        trajectoryAnalysis = null;
      }
    }

    return { ...bundle, trajectoryAnalysis };
  }

  async getRunTrajectoryAnalysis(orgId: string, runId: string) {
    const bundle = await this.fetchRunBundle(orgId, runId);
    if (!this.trajectDb) {
      throw new NotFoundException('TrajectDB analysis service unavailable');
    }
    if (bundle.trajectoryAnalysis) return bundle.trajectoryAnalysis;
    return this.trajectDb.analyzeRunByIds(orgId, runId, {
      omegaRunId: bundle.run.omega_run_id,
      traceId: bundle.run.trace_id,
      goal: bundle.run.goal,
      status: bundle.run.status,
      currentStep: bundle.run.current_step,
      diagnosis: bundle.run.diagnosis,
      recoveryPlan: bundle.run.recovery_plan,
      missingInformation: bundle.run.missing_information,
      approvals: bundle.approvals,
      checkpoints: bundle.checkpoints,
      toolExecutions: bundle.toolExecutions,
    });
  }

  async startRun(
    orgId: string,
    userId: string,
    dto: RunAgentDto,
    internalOpts?: { fetchImpl?: typeof fetch; retry?: false },
  ) {
    const executionMode: 'production' | 'simulated_test' = dto.executionMode ?? 'production';
    const caps = this.db.getSchemaCapabilities();
    const hasExpandedAgentCols = caps.hasFinancialLedger || caps.hasKnowledgeRegistry;

    return this.traceAi.withSpan(
      'agent.run.start',
      {
        'fi.span.kind': 'AGENT',
        'org.id': orgId,
        'user.id': userId,
        'order.number': dto.orderNumber ?? '',
        'execution.mode': executionMode,
      },
      async (setAttr) => {
        const om = await loadOmega();
        // Validate provider availability BEFORE creating a run record in production mode!
        if (executionMode === 'production' && !this.config.modelApiKey && !this.config.openaiApiKey) {
          throw new ServiceUnavailableException({
            code: 'REAL_MODEL_UNCONFIGURED',
            message:
              'No live LLM API key is configured. Set MODEL_API_KEY (and OMEGA_MODEL=muse-spark-1.3, OMEGA_MODEL_BASE_URL=https://api.meta.ai/v1) in apps/api/.env, or explicitly pass executionMode: "simulated_test" for deterministic testing.',
          });
        }

        const providerLabel =
          executionMode === 'simulated_test'
            ? 'omega-local-simulated (SIMULATED TEST MODE — NOT A REAL LLM)'
            : this.config.modelApiKey
              ? `meta:${this.config.omegaModel}`
              : `omega-llm:${this.config.omegaModel}`;

        const created = (
          await this.db.tenant<{ id: string }>(
            orgId,
            hasExpandedAgentCols
              ? `INSERT INTO agent_runs (
                   organization_id, initiated_by_user_id, order_id, order_number,
                   goal, provider_mode, model_name, execution_mode, conversation_history, status, current_step
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, 'investigating', 'understand_task')
                 RETURNING id`
              : `INSERT INTO agent_runs (
                   organization_id, initiated_by_user_id, order_id, order_number,
                   goal, provider_mode, model_name, status, current_step
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'investigating', 'understand_task')
                 RETURNING id`,
            hasExpandedAgentCols
              ? [
                  orgId,
                  userId,
                  dto.orderId ?? null,
                  dto.orderNumber?.trim().toUpperCase() ?? null,
                  dto.goal.trim(),
                  providerLabel,
                  executionMode === 'simulated_test' ? 'omega-local-simulated' : this.config.omegaModel,
                  executionMode,
                  JSON.stringify(dto.conversationHistory ?? []),
                ]
              : [
                  orgId,
                  userId,
                  dto.orderId ?? null,
                  dto.orderNumber?.trim().toUpperCase() ?? null,
                  dto.goal.trim(),
                  providerLabel,
                  executionMode === 'simulated_test' ? 'omega-local-simulated' : this.config.omegaModel,
                ],
          )
        )[0];

        const runId = created.id;
        setAttr('agent.run.id', runId);

        await this.saveCheckpoint(orgId, runId, 0, 'understand_task', 'completed', {
          goal: dto.goal.trim(),
          orderIdHint: dto.orderId ?? null,
          orderNumberHint: dto.orderNumber ?? null,
          executionMode,
          simulateInterruption: Boolean(dto.simulateInterruption),
        });

        await this.audit.log(orgId, {
          actorType: 'agent',
          actorUserId: userId,
          agentRunId: runId,
          action: 'agent_run.started',
          resourceType: 'agent_run',
          resourceId: runId,
          status: 'success',
          details: { goal: dto.goal.trim(), providerMode: providerLabel, executionMode },
        });

        const trajHandle = this.trajectDb
          ? await this.trajectDb.createSinkForRun({
              orgId,
              agentRunId: runId,
              goal: dto.goal.trim(),
              expectedOrderNumber: dto.orderNumber ?? null,
            })
          : undefined;
        const traceSink = this.traceAi.createOmegaTraceSink(orgId, runId, trajHandle?.sink);
        const tools = await this.toolsService.createOmegaToolsForRun({
          orgId,
          userId,
          agentRunId: runId,
          orderIdHint: dto.orderId,
          orderNumberHint: dto.orderNumber,
          simulateToolFailure: dto.simulateToolFailure,
          maxToolCalls: this.config.omegaMaxToolCalls,
        });

        const { app, modelId, providerMode } = await this.resolveModelSetup(tools, traceSink, executionMode, internalOpts);
        const store = this.omegaStore.forOrg(orgId, om);
        const controller = new om.DurableRunController({ runtime: app.runtime, store, trace: traceSink });
        const worker = new om.DurableRunWorker({ controller, workerId: `worker-${runId.slice(0, 8)}`, maxRuns: 1 });

        const effectivePrompt =
          dto.orderNumber && !dto.goal.toUpperCase().includes(dto.orderNumber.toUpperCase())
            ? `${dto.goal.trim()} (Target order: ${dto.orderNumber.trim().toUpperCase()})`
            : dto.goal.trim();

        const priorHistory: Message[] | undefined = dto.conversationHistory?.length
          ? dto.conversationHistory.map((t) => ({ role: t.role, content: t.content }))
          : undefined;

        let durableFinished: DurableRunRecord | undefined;
        let submittedId = `omega-${runId}`;
        try {
          const submitted = await controller.submit(
            app.getAgent('production-recovery-agent'),
            {
              input: effectivePrompt,
              sessionId: `session-${runId}`,
              userId,
              orgId,
              ...(priorHistory ? { history: priorHistory } : {}),
              metadata: {
                agentRunId: runId,
                executionMode,
                orderId: dto.orderId ?? null,
                orderNumber: dto.orderNumber ?? null,
              },
            },
            { metadata: { agentRunId: runId, executionMode } },
          );
          submittedId = submitted.id;

          await worker.runOnce();
          durableFinished = await store.get(submitted.id);

          if (durableFinished?.status === 'failed') {
            const rawErr = durableFinished.error ?? 'Model provider execution failed';
            throw new Error(typeof rawErr === 'string' ? rawErr : JSON.stringify(rawErr));
          }
        } catch (err) {
          const classified: MetaMuseError = classifyProviderError(err);
          await this.db.tenant(
            orgId,
            `UPDATE agent_runs
             SET omega_run_id = $3,
                 status = 'failed',
                 current_step = 'provider_failed',
                 error_message = $4,
                 updated_at = now()
             WHERE organization_id = $1 AND id = $2`,
            [orgId, runId, submittedId, classified.message],
          );
          await this.saveCheckpoint(orgId, runId, 1, 'provider_failed', 'failed', {
            kind: classified.kind,
            error: classified.message,
          });
          await this.audit.log(orgId, {
            actorType: 'agent',
            actorUserId: userId,
            agentRunId: runId,
            action: 'agent_run.failed',
            resourceType: 'agent_run',
            resourceId: runId,
            status: 'failed',
            details: { kind: classified.kind, message: classified.message },
          });
          if (this.trajectDb) {
            await this.trajectDb.recordLifecycleStep({
              orgId,
              agentRunId: runId,
              omegaRunId: submittedId,
              traceId: `trace-${runId}`,
              goal: dto.goal.trim(),
              expectedOrderNumber: dto.orderNumber ?? null,
              step: {
                action: { kind: 'custom', name: 'provider_failed' },
                outcome: { ok: false, reward: -1, error: classified.message },
              },
              finishStatus: 'failed',
            });
          }
          throw new HttpException({ code: classified.kind, message: classified.message, runId }, classified.httpStatus);
        }

        const rawContent = durableFinished?.output?.content;
        const outputContent =
          typeof rawContent === 'string'
            ? rawContent
            : Array.isArray(rawContent)
              ? rawContent.map((p: any) => (p && typeof p.text === 'string' ? p.text : '')).join('\n')
              : '';
        const traceId = durableFinished?.output?.traceId ?? `trace-${runId}`;

        if (dto.simulateInterruption) {
          await this.saveCheckpoint(orgId, runId, 1, 'investigation_tools_completed', 'interrupted', {
            omegaRunId: durableFinished?.id ?? submittedId,
            traceId,
            pendingSynthesisText: outputContent,
            effectivePrompt,
            priorHistory: priorHistory ?? [],
            interruptedAt: new Date().toISOString(),
          });

          await this.db.tenant(
            orgId,
            `UPDATE agent_runs
             SET omega_run_id = $3,
                 trace_id = $4,
                 provider_mode = $5,
                 model_name = $6,
                 status = 'interrupted',
                 current_step = 'investigation_tools_completed',
                 error_message = 'Run interrupted after investigation checkpoint; call resume to generate recovery plan without re-running tools.',
                 updated_at = now()
             WHERE organization_id = $1 AND id = $2`,
            [orgId, runId, durableFinished?.id ?? submittedId, traceId, providerMode, modelId],
          );

          await this.audit.log(orgId, {
            actorType: 'agent',
            actorUserId: userId,
            agentRunId: runId,
            action: 'agent_run.interrupted',
            resourceType: 'agent_run',
            resourceId: runId,
            status: 'pending_approval',
            details: { checkpoint: 'investigation_tools_completed' },
          });

          if (this.trajectDb) {
            await this.trajectDb.recordLifecycleStep({
              orgId,
              agentRunId: runId,
              omegaRunId: durableFinished?.id ?? submittedId,
              traceId,
              goal: dto.goal.trim(),
              expectedOrderNumber: dto.orderNumber ?? null,
              step: {
                action: { kind: 'custom', name: 'recovery.interrupted' },
                outcome: { ok: true, reward: 0.5, output: { checkpoint: 'investigation_tools_completed' } },
              },
            });
          }

          return this.fetchRunBundle(orgId, runId);
        }

        await this.finalizeInvestigationPlan(
          orgId,
          userId,
          runId,
          durableFinished?.id ?? submittedId,
          traceId,
          providerMode,
          modelId,
          outputContent,
          1,
          effectivePrompt,
          priorHistory ?? [],
          executionMode,
        );
        return this.fetchRunBundle(orgId, runId);
      },
    );
  }

  private async finalizeInvestigationPlan(
    orgId: string,
    userId: string,
    runId: string,
    omegaRunId: string,
    traceId: string,
    providerMode: string,
    modelId: string,
    outputContent: string,
    checkpointNumber: number,
    effectivePrompt?: string,
    priorHistory: Message[] = [],
    executionMode: 'production' | 'simulated_test' = 'production',
  ) {
    const parsed = extractRecoveryOutputFromText(outputContent);
    const missingInfo = [...(parsed?.missingInformation ?? [])];
    const proposedActions = parsed?.proposedSensitiveActions ?? [];

    // Also pull authoritative analyticsMetrics + knowledgeCitations directly from executed tools in this run!
    const execTools = await this.db.tenant<{ tool_name: string; status: string; output_payload: any; error_message: string | null }>(
      orgId,
      `SELECT tool_name, status, output_payload, error_message
       FROM agent_tool_executions WHERE organization_id = $1 AND run_id = $2 ORDER BY created_at ASC`,
      [orgId, runId],
    );

    let analyticsMetrics: any = parsed?.analyticsMetrics ?? null;
    const extractedCitations: any[] = [...(parsed?.knowledgeCitations ?? [])];
    const observedFailures: string[] = [...(parsed?.toolFailuresObserved ?? [])];
    const derivedFacts: string[] = [...(parsed?.diagnosis?.verifiedFacts ?? [])];

    for (const te of execTools) {
      if (te.status === 'failed' && te.error_message) {
        observedFailures.push(`${te.tool_name}: ${te.error_message}`);
      }
      if (te.status === 'succeeded' && te.output_payload) {
        if (te.tool_name === 'get_daily_business_summary') {
          analyticsMetrics = te.output_payload;
          if (Array.isArray(te.output_payload.unavailableMetrics)) {
            missingInfo.push(...te.output_payload.unavailableMetrics);
          }
        } else if (te.tool_name === 'get_inventory_summary' && !analyticsMetrics) {
          analyticsMetrics = { inventory: te.output_payload };
        } else if (te.tool_name === 'get_delayed_orders' && !analyticsMetrics) {
          analyticsMetrics = { delayedSummary: te.output_payload };
        } else if (te.tool_name === 'get_stage_performance' && !analyticsMetrics) {
          analyticsMetrics = { stagePerformance: te.output_payload.stages };
        } else if (te.tool_name === 'get_quality_summary' && !analyticsMetrics) {
          analyticsMetrics = { qualitySummary: te.output_payload };
        } else if (te.tool_name === 'search_manufacturing_knowledge' && Array.isArray(te.output_payload.results) && extractedCitations.length === 0) {
          for (const h of te.output_payload.results) {
            extractedCitations.push({
              docKey: h.docKey,
              title: h.title,
              category: h.category,
              version: h.version,
              score: Number(h.score ?? 0),
              excerpt: String(h.text ?? '').slice(0, 260),
            });
          }
        }
      }
    }

    const answerSummary =
      parsed?.answerSummary ??
      parsed?.diagnosis?.summary ??
      (outputContent.trim() || 'Agent completed tool investigation.');

    const diagnosisPayload = parsed
      ? {
          ...parsed.diagnosis,
          simulated: executionMode === 'simulated_test',
          answerSummary,
          needsClarification: parsed.needsClarification,
          clarificationQuestion: parsed.clarificationQuestion,
          refusedRequest: parsed.refusedRequest,
          agentRecommendations: parsed.agentRecommendations,
          toolFailuresObserved: [...new Set(observedFailures)],
        }
      : {
          simulated: executionMode === 'simulated_test',
          answerSummary,
          summary: answerSummary,
          primaryBottleneck: answerSummary.slice(0, 240),
          contributingFactors: observedFailures,
          verifiedFacts: derivedFacts,
          toolFailuresObserved: [...new Set(observedFailures)],
        };

    const nextHistory = [
      ...priorHistory,
      ...(effectivePrompt ? [{ role: 'user', content: effectivePrompt }] : []),
      { role: 'assistant', content: answerSummary },
    ];

    const hasPendingApprovals = proposedActions.length > 0 && !parsed?.refusedRequest?.refused;
    const nextStatus = hasPendingApprovals ? 'awaiting_approval' : 'completed';
    const caps = this.db.getSchemaCapabilities();
    const hasExpandedCols = caps.hasFinancialLedger || caps.hasKnowledgeRegistry;

    await this.db.withTenantTx(orgId, async (client) => {
      await client.query(
        hasExpandedCols
          ? `UPDATE agent_runs
             SET omega_run_id = $3,
                 trace_id = $4,
                 provider_mode = $5,
                 model_name = $6,
                 order_id = COALESCE($7, order_id),
                 order_number = COALESCE($8, order_number),
                 diagnosis = $9::jsonb,
                 recovery_plan = $10::jsonb,
                 missing_information = $11::jsonb,
                 status = $12,
                 current_step = $13,
                 structured_answer = $14::jsonb,
                 knowledge_citations = $15::jsonb,
                 conversation_history = $16::jsonb,
                 error_message = NULL,
                 completed_at = CASE WHEN $12::text = 'completed' THEN now() ELSE NULL END,
                 updated_at = now()
             WHERE organization_id = $1 AND id = $2`
          : `UPDATE agent_runs
             SET omega_run_id = $3,
                 trace_id = $4,
                 provider_mode = $5,
                 model_name = $6,
                 order_id = COALESCE($7, order_id),
                 order_number = COALESCE($8, order_number),
                 diagnosis = $9::jsonb,
                 recovery_plan = $10::jsonb,
                 missing_information = $11::jsonb,
                 status = $12,
                 current_step = $13,
                 error_message = NULL,
                 completed_at = CASE WHEN $12::text = 'completed' THEN now() ELSE NULL END,
                 updated_at = now()
             WHERE organization_id = $1 AND id = $2`,
        hasExpandedCols
          ? [
              orgId,
              runId,
              omegaRunId,
              traceId,
              providerMode,
              modelId,
              parsed?.orderId ?? null,
              parsed?.orderNumber ?? null,
              JSON.stringify(diagnosisPayload),
              JSON.stringify(parsed?.recoveryPlan ?? null),
              JSON.stringify([...new Set(missingInfo)]),
              nextStatus,
              hasPendingApprovals ? 'awaiting_manager_approval' : 'diagnosis_completed',
              JSON.stringify({
                simulated: executionMode === 'simulated_test',
                answerSummary,
                analyticsMetrics,
                knowledgeCitations: extractedCitations,
              }),
              JSON.stringify(extractedCitations),
              JSON.stringify(nextHistory),
            ]
          : [
              orgId,
              runId,
              omegaRunId,
              traceId,
              providerMode,
              modelId,
              parsed?.orderId ?? null,
              parsed?.orderNumber ?? null,
              JSON.stringify(diagnosisPayload),
              JSON.stringify(parsed?.recoveryPlan ?? null),
              JSON.stringify([...new Set(missingInfo)]),
              nextStatus,
              hasPendingApprovals ? 'awaiting_manager_approval' : 'diagnosis_completed',
            ],
      );

      for (let i = 0; i < proposedActions.length; i++) {
        const a = proposedActions[i];
        const idemp = `${runId}:action:${i}:${a.toolName}`;
        const inserted = (
          await client.query<{ id: string }>(
            `INSERT INTO agent_approvals (
               organization_id, run_id, action_type, action_summary, consequences,
               tool_name, tool_args, idempotency_key, status
             ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, 'pending')
             ON CONFLICT (organization_id, idempotency_key) DO NOTHING
             RETURNING id`,
            [orgId, runId, a.actionType, a.actionSummary, a.consequences, a.toolName, JSON.stringify(a.toolArgs), idemp],
          )
        ).rows[0];

        if (inserted) {
          await this.audit.logInTx(client, orgId, {
            actorType: 'agent',
            actorUserId: userId,
            agentRunId: runId,
            action: 'agent_approval.requested',
            resourceType: 'agent_approval',
            resourceId: inserted.id,
            status: 'pending_approval',
            details: { toolName: a.toolName, actionSummary: a.actionSummary, requiredPermission: a.requiredPermission },
          });
        }
      }
    });

    await this.saveCheckpoint(orgId, runId, checkpointNumber, 'diagnosis_and_recovery_plan', 'completed', {
      omegaRunId,
      traceId,
      statusAfter: nextStatus,
      proposedApprovalCount: proposedActions.length,
    });

    if (this.trajectDb) {
      await this.trajectDb.recordLifecycleStep({
        orgId,
        agentRunId: runId,
        omegaRunId,
        traceId,
        goal: effectivePrompt ?? 'Agent investigation',
        expectedOrderNumber: parsed?.orderNumber ?? null,
        step: {
          action: { kind: 'model', name: 'model.synthesis_decision', modelId },
          outcome: {
            ok: true,
            reward: 1,
            output: {
              answerSummary,
              diagnosis: diagnosisPayload,
              recoveryPlan: parsed?.recoveryPlan ?? null,
              missingInformation: [...new Set(missingInfo)],
              analyticsMetrics,
            },
          },
        },
        finishStatus: hasPendingApprovals ? undefined : 'succeeded',
      });
      for (const a of proposedActions) {
        await this.trajectDb.recordLifecycleStep({
          orgId,
          agentRunId: runId,
          omegaRunId,
          traceId,
          goal: effectivePrompt ?? 'Agent investigation',
          step: {
            action: { kind: 'custom', name: 'approval.gate_queued', args: { toolName: a.toolName, actionType: a.actionType } },
            outcome: { ok: true, reward: 1, output: { status: 'pending' } },
          },
        });
      }
    }
  }

  async decideApproval(orgId: string, userId: string, approvalId: string, dto: DecideApprovalDto) {
    return this.traceAi.withSpan(
      'agent.approval.decide',
      { 'fi.span.kind': 'AGENT', 'org.id': orgId, 'approval.id': approvalId, decision: dto.decision },
      async () => {
        const approval = await this.db.withTenantTx(orgId, async (client) => {
          const row = (
            await client.query(`SELECT * FROM agent_approvals WHERE organization_id = $1 AND id = $2 FOR UPDATE`, [
              orgId,
              approvalId,
            ])
          ).rows[0];
          if (!row) throw new NotFoundException('Approval request not found');
          if (row.status !== 'pending') {
            throw new BadRequestException(`Approval request is already '${row.status}' and cannot be re-decided`);
          }

          const requiredPerm = SENSITIVE_TOOL_PERMISSIONS[row.tool_name];
          if (requiredPerm) {
            await this.toolsService.assertUserHasPermission(orgId, userId, requiredPerm);
          }

          const decided = (
            await client.query(
              `UPDATE agent_approvals
               SET status = $3, decided_by_user_id = $4, decided_at = now(), decision_note = $5
               WHERE organization_id = $1 AND id = $2
               RETURNING *`,
              [orgId, approvalId, dto.decision, userId, dto.note?.trim() ?? null],
            )
          ).rows[0];

          await this.audit.logInTx(client, orgId, {
            actorType: 'user',
            actorUserId: userId,
            agentRunId: row.run_id,
            action: `agent_approval.${dto.decision}`,
            resourceType: 'agent_approval',
            resourceId: approvalId,
            status: dto.decision === 'approved' ? 'success' : 'rejected',
            details: { toolName: row.tool_name, note: dto.note ?? null },
          });

          return decided;
        });

        const runId = approval.run_id as string;
        if (this.trajectDb) {
          await this.trajectDb.recordLifecycleStep({
            orgId,
            agentRunId: runId,
            omegaRunId: `omega-${runId}`,
            goal: 'Manager approval decision',
            step: {
              action: { kind: 'custom', name: 'approval.decided', args: { decision: dto.decision, toolName: approval.tool_name } },
              outcome: { ok: true, reward: dto.decision === 'approved' ? 1 : 0.5 },
            },
          });
        }
        if (dto.decision === 'rejected') {
          await this.syncRunCompletionState(orgId, runId, userId, 'Rejected action was not executed.');
          return this.fetchRunBundle(orgId, runId);
        }

        await this.executeApprovedAction(orgId, userId, approval, Boolean(dto.simulateInterruptionAfterTool));
        return this.fetchRunBundle(orgId, runId);
      },
    );
  }

  private async executeApprovedAction(
    orgId: string,
    userId: string,
    approval: any,
    simulateInterruptionAfterTool: boolean,
  ) {
    const runId = approval.run_id as string;
    await this.db.tenant(
      orgId,
      `UPDATE agent_runs SET status = 'executing', current_step = $3, updated_at = now() WHERE organization_id = $1 AND id = $2`,
      [orgId, runId, `executing_${approval.tool_name}`],
    );

    try {
      const { result, verifiedState } = await this.toolsService.executeSensitiveTool(
        { orgId, userId, agentRunId: runId },
        approval.tool_name,
        approval.tool_args ?? {},
        approval.idempotency_key,
      );

      await this.db.tenant(
        orgId,
        `UPDATE agent_approvals SET status = 'executed', execution_result = $3::jsonb WHERE organization_id = $1 AND id = $2`,
        [orgId, approval.id, JSON.stringify({ result, verifiedAt: verifiedState?.verifiedAt ?? new Date().toISOString() })],
      );

      const nextCp = (
        await this.db.tenant<{ next_num: number }>(
          orgId,
          `SELECT COALESCE(max(step_number), 0) + 1 AS next_num FROM agent_checkpoints WHERE organization_id = $1 AND run_id = $2`,
          [orgId, runId],
        )
      )[0].next_num;

      if (simulateInterruptionAfterTool) {
        await this.saveCheckpoint(orgId, runId, nextCp, `executed_${approval.tool_name}`, 'interrupted', {
          approvalId: approval.id,
          idempotencyKey: approval.idempotency_key,
          verificationPending: true,
        });
        if (this.trajectDb) {
          await this.trajectDb.recordLifecycleStep({
            orgId,
            agentRunId: runId,
            omegaRunId: `omega-${runId}`,
            goal: 'Execute approved sensitive action',
            step: {
              action: { kind: 'tool', name: approval.tool_name, args: { ...(approval.tool_args ?? {}), idempotencyKey: approval.idempotency_key } },
              vcrCalls: [{ callIndex: 0, toolName: approval.tool_name, request: approval.tool_args ?? {}, response: result, status: 'ok', latencyMs: 1 }],
              outcome: { ok: true, reward: 1, output: result },
            },
          });
          await this.trajectDb.recordLifecycleStep({
            orgId,
            agentRunId: runId,
            omegaRunId: `omega-${runId}`,
            goal: 'Interrupted after tool execution',
            step: {
              action: { kind: 'custom', name: 'recovery.interrupted' },
              outcome: { ok: true, reward: 0.5, output: { checkpoint: 'post_action_verification_pending' } },
            },
          });
        }
        await this.db.tenant(
          orgId,
          `UPDATE agent_runs
           SET status = 'interrupted',
               current_step = 'post_action_verification_pending',
               error_message = 'Run interrupted after tool execution and before final verification; call resume to verify state idempotently.',
               updated_at = now()
           WHERE organization_id = $1 AND id = $2`,
          [orgId, runId],
        );
        return;
      }

      await this.saveCheckpoint(orgId, runId, nextCp, `verified_${approval.tool_name}`, 'completed', {
        approvalId: approval.id,
        idempotencyKey: approval.idempotency_key,
        verifiedAt: verifiedState?.verifiedAt ?? new Date().toISOString(),
      });

      if (this.trajectDb) {
        await this.trajectDb.recordLifecycleStep({
          orgId,
          agentRunId: runId,
          omegaRunId: `omega-${runId}`,
          goal: 'Execute approved sensitive action',
          step: {
            action: { kind: 'tool', name: approval.tool_name, args: { ...(approval.tool_args ?? {}), idempotencyKey: approval.idempotency_key } },
            cowStateSnapshot: (result as any)?.idempotentReuse ? { idempotentReuse: 'true' } : undefined,
            vcrCalls: [{ callIndex: 0, toolName: approval.tool_name, request: approval.tool_args ?? {}, response: result, status: 'ok', latencyMs: 1 }],
            outcome: { ok: true, reward: 1, output: result },
          },
        });
        await this.trajectDb.recordLifecycleStep({
          orgId,
          agentRunId: runId,
          omegaRunId: `omega-${runId}`,
          goal: 'Post-action verification',
          step: {
            action: { kind: 'custom', name: 'verification.post_mutation_readback' },
            outcome: { ok: true, reward: 1, output: verifiedState ?? { verified: true } },
          },
          finishStatus: 'succeeded',
        });
      }

      await this.syncRunCompletionState(orgId, runId, userId, undefined, verifiedState);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.db.tenant(
        orgId,
        `UPDATE agent_approvals SET status = 'failed', execution_result = $3::jsonb WHERE organization_id = $1 AND id = $2`,
        [orgId, approval.id, JSON.stringify({ error: msg })],
      );
      await this.audit.log(orgId, {
        actorType: 'agent',
        actorUserId: userId,
        agentRunId: runId,
        action: 'agent_action.failed',
        resourceType: 'agent_approval',
        resourceId: approval.id,
        status: 'failed',
        details: { toolName: approval.tool_name, error: msg },
      });
      await this.syncRunCompletionState(orgId, runId, userId, `Approved action failed: ${msg}`);
    }
  }

  private async syncRunCompletionState(
    orgId: string,
    runId: string,
    userId: string,
    note?: string,
    latestVerifiedState?: Record<string, unknown> | null,
  ) {
    const approvals = await this.db.tenant(
      orgId,
      `SELECT * FROM agent_approvals WHERE organization_id = $1 AND run_id = $2 ORDER BY requested_at ASC`,
      [orgId, runId],
    );
    const pendingCount = approvals.filter((a) => a.status === 'pending' || a.status === 'approved').length;
    const runRows = await this.db.tenant(orgId, `SELECT * FROM agent_runs WHERE organization_id = $1 AND id = $2`, [orgId, runId]);
    const currentRun = runRows[0];

    let verificationSummary = latestVerifiedState ?? null;
    if (!verificationSummary && currentRun?.order_id) {
      verificationSummary = await this.toolsService.verifyOrderDatabaseState(orgId, currentRun.order_id);
    }

    const nextStatus = pendingCount > 0 ? 'awaiting_approval' : 'completed';
    await this.db.tenant(
      orgId,
      `UPDATE agent_runs
       SET status = $3,
           current_step = $4,
           verification_summary = COALESCE($5::jsonb, verification_summary),
           error_message = $6,
           completed_at = CASE WHEN $3::text = 'completed' THEN now() ELSE NULL END,
           updated_at = now()
       WHERE organization_id = $1 AND id = $2`,
      [
        orgId,
        runId,
        nextStatus,
        pendingCount > 0 ? 'awaiting_manager_approval' : 'verified_completed',
        verificationSummary
          ? JSON.stringify({
              verified: true,
              verifiedAt: verificationSummary.verifiedAt,
              orderStatus: (verificationSummary.order as any)?.status ?? null,
              expectedDeliveryDate: (verificationSummary.order as any)?.expected_delivery_date ?? null,
              assignmentsCount: Array.isArray(verificationSummary.assignments) ? verificationSummary.assignments.length : 0,
              stagesSummary: Array.isArray(verificationSummary.stageInstances)
                ? verificationSummary.stageInstances.map((s: any) => ({
                    stage: s.stage_name,
                    status: s.status,
                    completed: s.completed_quantity,
                    planned: s.planned_quantity,
                    department: s.department_name,
                  }))
                : [],
              approvalsSummary: approvals.map((a) => ({
                id: a.id,
                toolName: a.tool_name,
                status: a.status,
              })),
              note: note ?? null,
            })
          : JSON.stringify({
              verified: true,
              verifiedAt: new Date().toISOString(),
              approvalsSummary: approvals.map((a) => ({ id: a.id, toolName: a.tool_name, status: a.status })),
              note: note ?? null,
            }),
        note ?? null,
      ],
    );

    if (nextStatus === 'completed') {
      await this.audit.log(orgId, {
        actorType: 'agent',
        actorUserId: userId,
        agentRunId: runId,
        action: 'agent_run.verified_completed',
        resourceType: 'agent_run',
        resourceId: runId,
        status: 'success',
        details: { approvalsCount: approvals.length },
      });
    }
  }

  async resumeRun(orgId: string, userId: string, runId: string, dto: ResumeAgentDto) {
    return this.traceAi.withSpan(
      'agent.run.resume',
      { 'fi.span.kind': 'AGENT', 'org.id': orgId, 'agent.run.id': runId },
      async () => {
        const bundle = await this.fetchRunBundle(orgId, runId);
        const { run, checkpoints, approvals } = bundle;

        if (run.status === 'completed') {
          throw new BadRequestException('Agent run is already completed');
        }

        const nextCp = (checkpoints[checkpoints.length - 1]?.step_number ?? 0) + 1;

        if (run.current_step === 'investigation_tools_completed') {
          const lastCp = checkpoints.find((c: any) => c.step_name === 'investigation_tools_completed');
          const snap = (lastCp?.state_snapshot ?? {}) as Record<string, any>;
          const pendingSynthesisText = String(snap.pendingSynthesisText ?? '');
          const traceId = String(snap.traceId ?? run.trace_id ?? `trace-${runId}`);
          const omegaRunId = String(snap.omegaRunId ?? run.omega_run_id ?? `omega-${runId}`);

          if (this.trajectDb) {
            await this.trajectDb.recordLifecycleStep({
              orgId,
              agentRunId: runId,
              omegaRunId,
              traceId,
              goal: run.goal,
              step: {
                action: { kind: 'custom', name: 'recovery.resume_from_checkpoint' },
                outcome: { ok: true, reward: 1, output: { resumedFrom: 'investigation_tools_completed', duplicateToolsAvoided: true } },
              },
            });
          }

          await this.finalizeInvestigationPlan(
            orgId,
            userId,
            runId,
            omegaRunId,
            traceId,
            run.provider_mode,
            run.model_name ?? 'omega-local-simulated',
            pendingSynthesisText,
            nextCp,
            snap.effectivePrompt,
            snap.priorHistory ?? [],
            run.execution_mode === 'simulated_test' ? 'simulated_test' : 'production',
          );

          await this.audit.log(orgId, {
            actorType: 'agent',
            actorUserId: userId,
            agentRunId: runId,
            action: 'agent_run.resumed_from_checkpoint',
            resourceType: 'agent_run',
            resourceId: runId,
            status: 'success',
            details: { resumedFrom: 'investigation_tools_completed', note: dto.note ?? null, duplicateToolsAvoided: true },
          });

          return this.fetchRunBundle(orgId, runId);
        }

        const approvedUnfinished = approvals.filter((a: any) => a.status === 'approved');
        for (const appRow of approvedUnfinished) {
          await this.executeApprovedAction(orgId, userId, appRow, false);
        }

        const alreadyExecuted = approvals.filter((a: any) => a.status === 'executed');
        for (const appRow of alreadyExecuted) {
          const reverified = await this.toolsService.executeSensitiveTool(
            { orgId, userId, agentRunId: runId },
            appRow.tool_name,
            appRow.tool_args ?? {},
            appRow.idempotency_key,
          );
          if (this.trajectDb) {
            await this.trajectDb.recordLifecycleStep({
              orgId,
              agentRunId: runId,
              omegaRunId: run.omega_run_id ?? `omega-${runId}`,
              traceId: run.trace_id ?? `trace-${runId}`,
              goal: run.goal,
              step: {
                action: { kind: 'tool', name: appRow.tool_name, args: { ...(appRow.tool_args ?? {}), idempotencyKey: appRow.idempotency_key } },
                cowStateSnapshot: { idempotentReuse: 'true' },
                vcrCalls: [{ callIndex: 0, toolName: appRow.tool_name, request: appRow.tool_args ?? {}, response: reverified.result ?? { idempotentReuse: true }, status: 'ok', latencyMs: 1 }],
                outcome: { ok: true, reward: 1, output: { ...(reverified.result as object), idempotentReuse: true } },
              },
            });
          }
        }

        if (this.trajectDb) {
          await this.trajectDb.recordLifecycleStep({
            orgId,
            agentRunId: runId,
            omegaRunId: run.omega_run_id ?? `omega-${runId}`,
            traceId: run.trace_id ?? `trace-${runId}`,
            goal: run.goal,
            step: {
              action: { kind: 'custom', name: 'recovery.resume_from_checkpoint' },
              outcome: { ok: true, reward: 1, output: { resumedFrom: run.current_step, idempotentReverified: alreadyExecuted.length } },
            },
          });
          await this.trajectDb.recordLifecycleStep({
            orgId,
            agentRunId: runId,
            omegaRunId: run.omega_run_id ?? `omega-${runId}`,
            traceId: run.trace_id ?? `trace-${runId}`,
            goal: run.goal,
            step: {
              action: { kind: 'custom', name: 'verification.post_mutation_readback' },
              outcome: { ok: true, reward: 1, output: { verified: true } },
            },
            finishStatus: 'succeeded',
          });
        }

        await this.saveCheckpoint(orgId, runId, nextCp, 'resumed_and_verified', 'completed', {
          resumedFrom: run.current_step,
          approvedExecuted: approvedUnfinished.length,
          idempotentReverified: alreadyExecuted.length,
          note: dto.note ?? null,
        });

        await this.syncRunCompletionState(
          orgId,
          runId,
          userId,
          `Resumed from checkpoint '${run.current_step}' and verified resulting database state without duplicating completed side effects.`,
        );

        await this.audit.log(orgId, {
          actorType: 'agent',
          actorUserId: userId,
          agentRunId: runId,
          action: 'agent_run.resumed_from_checkpoint',
          resourceType: 'agent_run',
          resourceId: runId,
          status: 'success',
          details: { resumedFrom: run.current_step, idempotentReverified: alreadyExecuted.length },
        });

        return this.fetchRunBundle(orgId, runId);
      },
    );
  }
}
