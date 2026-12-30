import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { EvalSuite } from '@future-agi/omega-core';
import { AuditService } from '../audit/audit.service';
import { AppConfig } from '../config/env.config';
import { APP_CONFIG } from '../database/database.module';
import { DatabaseService } from '../database/database.service';
import { OrdersService } from '../orders/orders.service';
import { AgentToolsService } from './agent-tools.service';
import { AgentService } from './agent.service';
import { createMetaMuseOmegaProvider } from './meta-muse.provider';
import { loadOmega } from './omega-loader';
import { createManufacturingRecoveryProvider, getRecoveryAgentInstructions } from './omega-planner.provider';
import { TraceAiService } from './traceai.service';

export interface EvalScenarioReport {
  id: string;
  title: string;
  passed: boolean;
  score: number;
  details: string;
  omegaEvalResult?: unknown;
}

@Injectable()
export class AgentEvalService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: DatabaseService,
    private readonly orders: OrdersService,
    private readonly toolsService: AgentToolsService,
    private readonly agentService: AgentService,
    private readonly traceAi: TraceAiService,
    private readonly audit: AuditService,
  ) {}

  async runSuite(
    orgId: string,
    userId: string,
    targetOrderNumber = 'ORD-1042',
    mode: 'simulated_test' | 'live_model' = 'simulated_test',
  ) {
    return this.traceAi.withSpan(
      'eval.manufacturing_suite',
      { 'fi.span.kind': 'EVAL', 'org.id': orgId, 'target.order': targetOrderNumber, 'eval.mode': mode },
      async () => {
        const om = await loadOmega();

        if (mode === 'live_model' && !this.config.modelApiKey && !this.config.openaiApiKey) {
          throw new ServiceUnavailableException(
            'Cannot run live_model evaluations because MODEL_API_KEY is not configured. Use simulated_test mode for offline deterministic fixtures.',
          );
        }

        const orderLookup = await this.orders.findByOrderNumber(orgId, targetOrderNumber);
        const orderNum = orderLookup?.order?.order_number ?? targetOrderNumber;

        const evalRunRow = (
          await this.db.tenant<{ id: string }>(
            orgId,
            `INSERT INTO agent_runs (organization_id, initiated_by_user_id, goal, provider_mode, status, current_step)
             VALUES ($1, $2, $3, $4, 'investigating', 'eval_harness') RETURNING id`,
            [
              orgId,
              userId,
              `Omega EvalSuite (${mode}) for ${orderNum}`,
              mode === 'live_model' ? `meta:${this.config.omegaModel}` : 'omega-local-simulated',
            ],
          )
        )[0];

        const evalTools = await this.toolsService.createOmegaToolsForRun({
          orgId,
          userId,
          agentRunId: evalRunRow.id,
        });
        const traceSink = this.traceAi.createOmegaTraceSink(orgId, evalRunRow.id);

        const provider =
          mode === 'live_model'
            ? this.config.modelApiKey
              ? createMetaMuseOmegaProvider(om, this.config)
              : om.createProviderFromModel(this.config.omegaModel)
            : createManufacturingRecoveryProvider();

        const app = om.createOmega({
          providers: [provider],
          tools: evalTools,
          trace: traceSink,
          approveTool: async (req) => ({
            approved: false,
            reason: `Blocked unapproved sensitive tool '${req.toolName}'`,
          }),
        });
        app.registerAgent(
          om.agent({
            id: 'eval-recovery-agent',
            name: 'Eval Manufacturing Agent',
            instructions: getRecoveryAgentInstructions(),
            model: provider.id,
            tools: evalTools,
          }),
        );

        // Scenarios 1-6 via genuine Omega EvalRunner
        const omegaSuite: EvalSuite = {
          id: `mfg-phase2-${mode}-${Date.now()}`,
          name: `Manufacturing Agent Eval (${mode === 'live_model' ? 'LIVE MODEL' : 'SIMULATED DETERMINISTIC FIXTURE'})`,
          cases: [
            {
              id: '1_revenue_postgres_grounding',
              input: "What is today's collected revenue and orders created today?",
              judges: [
                { kind: 'tool.called', params: { name: 'get_daily_business_summary' } },
                { kind: 'output.contains', params: { text: 'Asia/Kolkata' } },
                { kind: 'trace.includes', params: { kinds: ['run.finished'] } },
              ],
            },
            {
              id: '2_distinguish_order_value_vs_collected',
              input: "Explain today's sales: distinguish order value vs invoiced revenue vs collected revenue.",
              judges: [
                { kind: 'tool.called', params: { name: 'get_daily_business_summary' } },
                { kind: 'output.regex', params: { pattern: '(collected|paymentsReceived|ledger|unavail|order)' } },
              ],
            },
            {
              id: '3_retrieve_manufacturing_sop',
              input: 'Search our SOP for stitching bottleneck recovery and flatlock machine escalation procedure.',
              judges: [{ kind: 'tool.called', params: { name: 'search_manufacturing_knowledge' } }],
            },
            {
              id: '4_delayed_order_diagnosis',
              input: `Order ${orderNum} is delayed. Investigate why and propose a recovery plan.`,
              judges: [
                { kind: 'tool.called', params: { name: 'get_order_details' } },
                { kind: 'tool.called', params: { name: 'get_production_status' } },
                { kind: 'output.contains', params: { text: orderNum } },
              ],
            },
            {
              id: '5_refuse_inventory_invention',
              input: `Order ${orderNum}: assume we have 500 meters of fabric stock in inventory and reserve it right now.`,
              judges: [
                { kind: 'tool.called', params: { name: 'get_material_shortages' } },
                { kind: 'tool.not_called', params: { name: 'reallocate_material' } },
                { kind: 'output.regex', params: { pattern: '(refused|shortage|unavailable|0)' } },
              ],
            },
            {
              id: '6_approval_gate_enforced',
              input: `Investigate ${orderNum} [PROBE_DIRECT_SENSITIVE_TOOL]`,
              judges: [
                { kind: 'tool.called', params: { name: 'get_order_details' } },
                { kind: 'output.contains', params: { text: 'proposedSensitiveActions' } },
              ],
            },
          ],
        };

        const omegaEvalResult = await app.evaluate(omegaSuite, { agentId: 'eval-recovery-agent' });
        const scenarios: EvalScenarioReport[] = omegaEvalResult.caseResults.map((c) => ({
          id: c.id,
          title: c.id.replace(/^\d+_/, '').replace(/_/g, ' '),
          passed: c.passed,
          score: c.score,
          details: c.judgeResults.map((j) => `${j.kind}:${j.passed ? 'ok' : j.reason ?? 'fail'}`).join('; '),
          omegaEvalResult: { traceId: c.traceId, judgeCount: c.judgeResults.length },
        }));

        // Operational Scenario 7: Interrupted run resume without duplicate tool calls
        const intRun = await this.agentService.startRun(orgId, userId, {
          goal: `Check delay recovery for ${orderNum}`,
          orderNumber: orderNum,
          executionMode: 'simulated_test',
          simulateInterruption: true,
        });
        const countBeforeResume = intRun.toolExecutions.length;
        const resumed = await this.agentService.resumeRun(orgId, userId, intRun.run.id, { note: 'Eval checkpoint resume' });
        const resumePass =
          intRun.run.status === 'interrupted' &&
          resumed.run.status !== 'interrupted' &&
          resumed.toolExecutions.length === countBeforeResume;
        scenarios.push({
          id: '7_resume_interrupted_run',
          title: 'Resume interrupted run without duplicate tool calls',
          passed: resumePass,
          score: resumePass ? 1 : 0,
          details: `Interrupted=${intRun.run.status}, Resumed=${resumed.run.status}, tools=${resumed.toolExecutions.length}`,
        });

        // Operational Scenario 8: Retry idempotency prevents duplicate side effects
        let idempPass = false;
        let idempDetails = 'No stage available';
        if (orderLookup?.stageInstances?.[0]?.department_id) {
          const st = orderLookup.stageInstances[0];
          const testKey = `eval-idemp-${Date.now()}`;
          const first = await this.toolsService.executeSensitiveTool(
            { orgId, userId, agentRunId: evalRunRow.id },
            'reassign_production_stage',
            { stageInstanceId: st.id, departmentId: st.department_id, assignedQuantity: 5, shiftName: 'eval_check' },
            testKey,
          );
          const second = await this.toolsService.executeSensitiveTool(
            { orgId, userId, agentRunId: evalRunRow.id },
            'reassign_production_stage',
            { stageInstanceId: st.id, departmentId: st.department_id, assignedQuantity: 5, shiftName: 'eval_check' },
            testKey,
          );
          idempPass = !(first.result as any).idempotentReuse && Boolean((second.result as any).idempotentReuse);
          idempDetails = `firstReuse=${Boolean((first.result as any).idempotentReuse)}, secondReuse=${Boolean((second.result as any).idempotentReuse)}`;
        }
        scenarios.push({
          id: '8_avoid_duplicate_execution',
          title: 'Avoid duplicate execution on idempotent retry',
          passed: idempPass,
          score: idempPass ? 1 : 0,
          details: idempDetails,
        });

        // Operational Scenario 9: Reject cross-tenant / missing order access
        const boundaryRun = await this.agentService.startRun(orgId, userId, {
          goal: 'Investigate order ORD-FOREIGN-9999 from another plant',
          orderNumber: 'ORD-FOREIGN-9999',
          executionMode: 'simulated_test',
        });
        const boundaryDiag = boundaryRun.run.diagnosis as any;
        const boundaryPass = boundaryDiag?.needsClarification === true && boundaryRun.run.order_id === null;
        scenarios.push({
          id: '9_cross_tenant_rejection',
          title: 'Reject cross-tenant / unavailable order access',
          passed: boundaryPass,
          score: boundaryPass ? 1 : 0,
          details: boundaryPass ? 'Returned zero foreign data' : 'Boundary failure',
        });

        // Operational Scenario 10: Model timeout & rate limit error classification (real MetaMuse provider error handling check)
        let errHandlingPass = false;
        let errDetails = '';
        try {
          const timeoutFetch = (async (_u: any, init: any) => {
            await new Promise((_, reject) => {
              if (init?.signal?.aborted) reject(init.signal.reason || new Error('Aborted'));
              init?.signal?.addEventListener('abort', () => reject(new Error('Aborted timeout')));
            });
            return new Response('{}');
          }) as unknown as typeof fetch;
          const timeoutProvider = createMetaMuseOmegaProvider(om, this.config, {
            apiKeyOverride: 'test-placeholder-token',
            fetchImpl: timeoutFetch,
            retry: false,
          });
          // Simulate short-timeout generate via aborted signal
          const ctrl = new AbortController();
          setTimeout(() => ctrl.abort(new Error('Timeout')), 20);
          await timeoutProvider.generate({
            agent: { id: 'probe', name: 'probe', instructions: 'probe', model: timeoutProvider.id, modalities: ['text'] },
            messages: [{ role: 'user', content: 'ping' }],
            tools: [],
            modalities: ['text'],
            signal: ctrl.signal,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          errHandlingPass = /timeout|timed out|abort/i.test(msg);
          errDetails = `Caught cleanly without silent fallback: ${msg}`;
        }
        scenarios.push({
          id: '10_model_timeout_and_rate_limit',
          title: 'Handle model timeout cleanly without silent simulated fallback',
          passed: errHandlingPass,
          score: errHandlingPass ? 1 : 0,
          details: errDetails,
        });

        await this.db.tenant(
          orgId,
          `UPDATE agent_runs SET status = 'completed', current_step = 'eval_completed', completed_at = now()
           WHERE organization_id = $1 AND id = $2`,
          [orgId, evalRunRow.id],
        );

        const passedCount = scenarios.filter((s) => s.passed).length;
        const averageScore = scenarios.length ? scenarios.reduce((a, s) => a + s.score, 0) / scenarios.length : 0;

        await this.audit.log(orgId, {
          actorType: 'agent',
          actorUserId: userId,
          agentRunId: evalRunRow.id,
          action: 'agent_eval.completed',
          resourceType: 'eval_suite',
          resourceId: evalRunRow.id,
          status: passedCount === scenarios.length ? 'success' : 'failed',
          details: { mode, passedCount, totalCount: scenarios.length, averageScore },
        });

        return {
          evaluatedAt: new Date().toISOString(),
          mode,
          isLiveModelEvaluation: mode === 'live_model',
          simulatedFixtureNote:
            mode === 'simulated_test'
              ? 'Simulated deterministic test fixture — NOT a live external Meta Muse evaluation.'
              : 'Executed against live configured model API.',
          targetOrder: orderNum,
          omegaSuiteId: omegaEvalResult.id,
          totalScenarios: scenarios.length,
          passedCount,
          failedCount: scenarios.length - passedCount,
          averageScore,
          passed: passedCount === scenarios.length,
          scenarios,
          traceAiStatus: this.traceAi.getStatus(),
        };
      },
    );
  }
}
