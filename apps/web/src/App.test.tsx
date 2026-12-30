import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { App } from './App';
import { AgentWorkspaceView } from './components/AgentWorkspaceView';
import { DashboardView } from './components/DashboardView';

describe('Manufacturing Platform Frontend', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('renders AuthGate cleanly when unauthenticated', async () => {
    render(<App />);
    expect(screen.getByText('LoomPulse Ops')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign in to workspace/i })).toBeInTheDocument();
  });

  it('renders Dashboard metrics and API error retry state cleanly', () => {
    const onRefresh = vi.fn();
    const { rerender } = render(
      <DashboardView
        data={null}
        loading={false}
        error="Database unavailable"
        onRefresh={onRefresh}
        onSeedDemo={vi.fn()}
        seeding={false}
        onNavigateAgent={vi.fn()}
      />,
    );
    expect(screen.getByText(/Database unavailable/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    rerender(
      <DashboardView
        data={{
          orders: { total_orders: 4, active_orders: 3, delayed_orders: 1, orders_at_risk: 2 },
          production: { total_planned_units: 1000, total_completed_units: 400, completed_stages: 3, active_stages: 1, delayed_stages: 1, rework_stages: 1 },
          inventory: { open_shortages: 2, total_shortage_qty: 900 },
          quality: { open_quality_issues: 1, total_rework_units: 25, total_rejected_units: 15 },
          recentActivity: [],
        }}
        loading={false}
        error={null}
        onRefresh={onRefresh}
        onSeedDemo={vi.fn()}
        seeding={false}
        onNavigateAgent={vi.fn()}
      />,
    );
    expect(screen.getByText('Delayed Orders')).toBeInTheDocument();
    expect(screen.getByText(/40% Output Logged/)).toBeInTheDocument();
  });

  it('renders conversational revenue metrics, SOP citations, approval workflow, and checkpoint resume', async () => {
    const mockFetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith('/agent/status')) {
        return new Response(
          JSON.stringify({
            realProviderConfigured: false,
            activeProvider: 'unconfigured',
            qdrant: { configured: false, collection: 'manufacturing_sops_v1' },
            trajectDb: { embeddedEngineActive: true, remoteServerConfigured: false },
            schemaCapabilities: { hasFinancialLedger: false },
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/agent/runs') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify([{ id: 'run-1', order_number: 'ORD-1042', goal: 'Recover ORD-1042', status: 'interrupted' }]),
          { status: 200 },
        );
      }
      if (u.endsWith('/agent/traces?limit=40')) {
        return new Response(
          JSON.stringify({ status: { note: 'Local TraceAI spans active' }, spans: [{ spanId: 'sp1', name: 'agent.run.start', durationMs: 42, statusCode: 1 }] }),
          { status: 200 },
        );
      }
      if (u.endsWith('/agent/runs/run-1') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            run: {
              id: 'run-1',
              order_number: 'ORD-1042',
              goal: 'Order ORD-1042 is delayed.',
              status: 'interrupted',
              execution_mode: 'simulated_test',
              provider_mode: 'omega-local-simulated (SIMULATED TEST MODE — NOT A REAL LLM)',
              current_step: 'investigation_tools_completed',
              diagnosis: {
                simulated: true,
                primaryBottleneck: 'Stitching bottleneck',
                verifiedFacts: ['Order ORD-1042 qty 1000 pcs'],
              },
              missing_information: ['Supplier ETA for PO-ZIP-4410 is unset.'],
              structured_answer: {
                answerSummary: 'Order ORD-1042 delayed at Stitching.',
                analyticsMetrics: {
                  reportingDateIst: '2026-12-30',
                  timezone: 'Asia/Kolkata',
                  source: 'postgresql_rls',
                  orders: { createdTodayCount: 2, ordersTotalValue: 120000 },
                  financial: {
                    currency: 'INR',
                    totalActiveInvoicedAmount: 80000,
                    paymentsReceivedTodayAmount: 30000,
                    totalOutstandingBalance: 50000,
                  },
                },
              },
              knowledge_citations: [
                {
                  docKey: 'SOP-STITCH-02',
                  title: 'Stitching Line Bottleneck Recovery',
                  category: 'stitching',
                  version: '1.4',
                  score: 0.89,
                  excerpt: 'Escalate backlog above 50% capacity to Backup Line B.',
                },
              ],
              recovery_plan: {
                rootCause: 'Stitching Line A downtime',
                quantityAffected: 665,
                responsibleDepartment: 'Stitching Line B',
                requiredActions: ['Shift 350 pcs to Line B'],
                risks: ['Missed export sailing'],
                deliveryEstimateStatus: 'calculable',
                revisedEstimatedDeliveryDate: '2027-01-04',
              },
            },
            approvals: [
              {
                id: 'app-1',
                tool_name: 'reassign_production_stage',
                action_summary: 'Assign 350 pcs to Stitching Line B',
                consequences: 'Updates stage assignment.',
                idempotency_key: 'run-1:action:0:reassign_production_stage',
                status: 'pending',
              },
            ],
            checkpoints: [{ id: 'cp-1', step_number: 1, step_name: 'investigation_tools_completed', status: 'interrupted' }],
            toolExecutions: [{ id: 'te-1', tool_name: 'get_order_details', status: 'succeeded', duration_ms: 12 }],
            trajectoryAnalysis: {
              schemaVersion: 'trajectdb.analysis.v1',
              engines: { embeddedTrajectDb: true, schemaVersion: 'omega.trajectdb.v1', remoteServerStatus: 'pending_configuration' },
              identifiers: { trajectoryId: 'trj_run-1', omegaRunId: 'omega-1', traceId: 'trace-1' },
              verdict: 'healthy',
              failureDetected: false,
              recoveredFromInterruption: false,
              primaryCategory: 'none',
              exactFailedStepIndex: null,
              likelyCause: 'All steps verified cleanly.',
              integrity: { valid: true, piiRedactionCount: 2 },
              steps: [{ stepIndex: 0, kind: 'tool', name: 'get_order_details', ok: true, reward: 1 }],
            },
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/agent/runs/run-1/resume')) {
        return new Response(
          JSON.stringify({
            run: {
              id: 'run-1',
              order_number: 'ORD-1042',
              goal: 'Order ORD-1042 is delayed.',
              status: 'awaiting_approval',
              provider_mode: 'omega-local-simulated',
              current_step: 'awaiting_manager_approval',
              diagnosis: { verifiedFacts: ['Order ORD-1042 qty 1000 pcs'] },
              missing_information: [],
              recovery_plan: {
                rootCause: 'Stitching Line A downtime',
                quantityAffected: 665,
                requiredActions: ['Shift 350 pcs to Line B'],
                risks: [],
                deliveryEstimateStatus: 'calculable',
                revisedEstimatedDeliveryDate: '2027-01-04',
              },
            },
            approvals: [
              {
                id: 'app-1',
                tool_name: 'reassign_production_stage',
                action_summary: 'Assign 350 pcs to Stitching Line B',
                consequences: 'Updates stage assignment.',
                idempotency_key: 'run-1:action:0:reassign_production_stage',
                status: 'pending',
              },
            ],
            checkpoints: [],
            toolExecutions: [],
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/agent/approvals/app-1/decide')) {
        return new Response(
          JSON.stringify({
            run: {
              id: 'run-1',
              order_number: 'ORD-1042',
              goal: 'Order ORD-1042 is delayed.',
              status: 'completed',
              provider_mode: 'omega-local-simulated',
              current_step: 'verified_completed',
              diagnosis: { verifiedFacts: ['Order ORD-1042 qty 1000 pcs'] },
              missing_information: [],
              verification_summary: { verified: true, verifiedAt: new Date().toISOString(), orderStatus: 'delayed', assignmentsCount: 1 },
            },
            approvals: [
              {
                id: 'app-1',
                tool_name: 'reassign_production_stage',
                action_summary: 'Assign 350 pcs to Stitching Line B',
                consequences: 'Updates stage assignment.',
                idempotency_key: 'run-1:action:0:reassign_production_stage',
                status: 'executed',
              },
            ],
            checkpoints: [],
            toolExecutions: [],
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/agent/trajectdb/benchmark')) {
        return new Response(
          JSON.stringify({
            remoteVerification: { status: 'pending_configuration (TRAJECTDB_URL not set)' },
            summary: { truePositives: 6, trueNegatives: 2, falsePositives: 0, falseNegatives: 0, exactStepLocalizationRate: 1, allPiiScrubbedCleanly: true },
            scenarios: [{ scenarioId: '1_healthy', title: 'Healthy task', expectedCategory: 'none', predictedCategory: 'none', expectedFailedStepIndex: null, predictedFailedStepIndex: null, classificationOutcome: 'TN' }],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);

    render(<AgentWorkspaceView orgId="00000000-0000-0000-0000-000000000001" />);

    expect(await screen.findByText(/No Live LLM Configured/i)).toBeInTheDocument();
    expect(await screen.findByText(/INR 30000/i)).toBeInTheDocument();
    expect(await screen.findByText(/SOP-STITCH-02/i)).toBeInTheDocument();
    expect(await screen.findByText(/TrajectDB Trajectory & Failure Analysis/i)).toBeInTheDocument();
    expect(await screen.findByText(/trj_run-1/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Run TrajectDB 8-Case Analysis/i }));
    expect(await screen.findByText(/TP=6, TN=2, FP=0, FN=0/i)).toBeInTheDocument();

    const resumeBtn = await screen.findByRole('button', { name: /Resume from Last Checkpoint/i });
    fireEvent.click(resumeBtn);

    await waitFor(() => {
      expect(screen.getByText('awaiting approval')).toBeInTheDocument();
    });

    const approveBtn = await screen.findByRole('button', { name: /Approve & Execute/i });
    fireEvent.click(approveBtn);

    await waitFor(() => {
      expect(screen.getByText(/Post-Execution PostgreSQL Verification Passed/i)).toBeInTheDocument();
    });
  });
});
