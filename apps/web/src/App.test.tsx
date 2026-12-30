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

  it('guides new authenticated user through multi-step onboarding wizard and opens populated real dashboard', async () => {
    window.localStorage.clear();
    window.sessionStorage.setItem(
      'mfg_auth_tokens_v1',
      JSON.stringify({ accessToken: 'tok-access', refreshToken: 'tok-refresh' }),
    );

    let initialized = false;
    let capturedInitBody: any = null;

    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith('/auth/me')) {
        return new Response(
          JSON.stringify({
            user: { id: 'u-1', email: 'founder@apexapparel.com' },
            organizations: initialized
              ? [{ organization_id: 'org-1', name: 'Apex Apparel Works' }]
              : [],
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/organizations/onboarding/templates')) {
        return new Response(
          JSON.stringify({
            industries: [
              {
                industryKey: 'apparel',
                industryLabel: 'Apparel & Garments',
                workflowName: 'Apparel Production Pipeline',
                description: 'Standard garment flow',
                stages: [
                  { code: 'ORDER_RECEIVED', name: 'Order Received', position: 1, departmentCode: 'OPS', departmentName: 'Operations', slaHours: 8, required: true, needsQc: false, requiresApproval: false },
                  { code: 'CUTTING', name: 'Cutting', position: 2, departmentCode: 'CUT', departmentName: 'Cutting', slaHours: 24, required: true, needsQc: true, requiresApproval: false },
                  { code: 'DISPATCH', name: 'Dispatch', position: 3, departmentCode: 'DISP', departmentName: 'Dispatch', slaHours: 8, required: true, needsQc: false, requiresApproval: true },
                ],
                suggestedDepartments: [
                  { code: 'OPS', name: 'Operations', defaultWorkers: 4, defaultDailyCapacity: 500 },
                  { code: 'CUT', name: 'Cutting', defaultWorkers: 10, defaultDailyCapacity: 800 },
                  { code: 'DISP', name: 'Dispatch', defaultWorkers: 4, defaultDailyCapacity: 800 },
                ],
              },
              {
                industryKey: 'plastics',
                industryLabel: 'Injection Molding & Plastics',
                workflowName: 'Plastics Production Flow',
                description: 'Molding pipeline',
                stages: [
                  { code: 'MOLDING', name: 'Injection Molding', position: 1, departmentCode: 'MOLD', departmentName: 'Molding', slaHours: 24, required: true, needsQc: true, requiresApproval: false },
                ],
                suggestedDepartments: [
                  { code: 'MOLD', name: 'Molding', defaultWorkers: 6, defaultDailyCapacity: 1000 },
                ],
              },
            ],
            roles: [
              { name: 'Admin', description: 'Admin' },
              { name: 'Production Manager', description: 'PM' },
            ],
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/organizations/onboarding/initialize') && init?.method === 'POST') {
        capturedInitBody = JSON.parse(String(init.body || '{}'));
        initialized = true;
        return new Response(
          JSON.stringify({ organizationId: 'org-1', status: 'completed', idempotentReplay: false }),
          { status: 201 },
        );
      }
      if (u.endsWith('/organizations/org-1/onboarding')) {
        return new Response(
          JSON.stringify({
            organizationId: 'org-1',
            onboarding: { status: 'completed', currentStep: 9, completedSteps: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/organizations/org-1/dashboard')) {
        return new Response(
          JSON.stringify({
            organizationProfile: {
              legalName: 'Apex Apparel Works',
              companyProfile: { companyName: 'Apex Apparel Works', industry: 'Apparel & Garments', country: 'India', state: 'Tamil Nadu' },
              manufacturingProfile: { manufacturingModel: 'make_to_order', productsManufactured: 'Cotton T-Shirts', monthlyProductionCapacity: 10000, capacityUnit: 'units' },
              businessConfig: { defaultCurrency: 'INR' },
            },
            orders: { total_orders: '0', active_orders: '0', in_production_orders: '0', completed_orders: '0', delayed_orders: '0' },
            production: { total_planned_units: '0', total_completed_units: '0' },
            inventory: { material_count: '0', shortage_count: '0' },
            quality: { failed_inspections: '0' },
            lowStockMaterials: [],
            departmentStatus: [{ id: 'd1', name: 'Cutting', code: 'CUT', daily_capacity_units: 800, active_stages: '0', completed_stages: '0', delayed_stages: '0', completed_units: '0', planned_units: '0' }],
            pendingApprovals: [],
            agentInsights: [],
            recentActivity: [],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);

    render(<App />);

    expect(await screen.findByText(/Welcome to LoomPulse Ops/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Save & Continue/i }));

    expect(await screen.findByText(/Company & Factory Locations/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Save & Continue/i }));
    expect(await screen.findByText(/Company \/ business name is required\./i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Company \/ Business Name \*/i), {
      target: { value: 'Apex Apparel Works' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Save & Continue/i }));

    expect(await screen.findByRole('heading', { name: /Manufacturing Profile/i })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Products Manufactured \*/i), {
      target: { value: 'Cotton T-Shirts' },
    });

    // Step 3 -> 4 -> 5 -> 6 -> 7 -> 8 -> 9
    for (let s = 3; s <= 8; s++) {
      fireEvent.click(screen.getByRole('button', { name: /Save & Continue/i }));
    }

    expect(await screen.findByText(/Confirm & initialize my manufacturing workspace/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirm & initialize my manufacturing workspace/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Initialize Workspace/i }));

    expect(
      await screen.findByText(/Your workspace is initialized — create your first live order, inventory receipt, or batch\./i),
    ).toBeInTheDocument();
    expect(screen.getByText('Apex Apparel Works')).toBeInTheDocument();
    expect(capturedInitBody?.companyProfile?.companyName).toBe('Apex Apparel Works');
    expect(capturedInitBody?.manufacturingProfile?.productsManufactured).toBe('Cotton T-Shirts');
  });
});
