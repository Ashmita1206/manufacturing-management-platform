const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const PORT = 3104;
const BASE = `http://127.0.0.1:${PORT}`;
let serverProc;

async function startServer() {
  serverProc = spawn(process.execPath, ['dist/main.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), RATE_LIMIT: '1000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  serverProc.stdout.on('data', (d) => (logs += d.toString()));
  serverProc.stderr.on('data', (d) => (logs += d.toString()));

  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Stage L API server failed to start on ${BASE}: ${logs}`);
}

async function api(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

describe('Stage L: End-to-End Apparel Production Recovery Demonstration', () => {
  before(startServer);
  after(() => {
    if (serverProc) serverProc.kill();
  });

  it('proves pre-0004 schema compatibility, delayed order + material shortage recovery, approval gating, crash resume idempotency, controlled TrajectDB failure localization, PII redaction, and tenant isolation', async () => {
    const ts = Date.now();
    const pass = 'StageL!Strong99';
    const ownerEmail = `stagel-owner-${ts}@threadcraft.example`;
    const foreignEmail = `stagel-foreign-${ts}@otherplant.example`;

    // 1. Pre-migration 0004 compatibility check via /health & finance endpoints
    const health = await api('GET', '/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.dbRole, 'app_api');
    assert.equal(health.json.schemaCapabilities.hasFinancialLedger, false);
    assert.equal(health.json.schemaCapabilities.hasKnowledgeRegistry, false);
    assert.equal(health.json.trajectDb.embeddedEngineActive, true);

    assert.equal((await api('POST', '/auth/register', { email: ownerEmail, password: pass })).status, 201);
    assert.equal((await api('POST', '/auth/register', { email: foreignEmail, password: pass })).status, 201);
    const ownerTok = (await api('POST', '/auth/login', { email: ownerEmail, password: pass })).json.accessToken;
    const foreignTok = (await api('POST', '/auth/login', { email: foreignEmail, password: pass })).json.accessToken;

    const orgA = (await api('POST', '/organizations', { legalName: `Stage L Apparel Plant A ${ts}` }, ownerTok)).json.id;
    const orgB = (await api('POST', '/organizations', { legalName: `Stage L Foreign Plant B ${ts}` }, foreignTok)).json.id;
    assert.ok(orgA && orgB);

    // Seed synthetic apparel factory scenario (ORD-1042 delayed + cotton shortage, ORD-1043 0 denim + unset zipper ETA, ORD-1044 QC rework)
    const seedRes = await api('POST', `/organizations/${orgA}/demo/seed`, {}, ownerTok);
    assert.equal(seedRes.status, 201);

    // Pre-0004 compatibility: finance.read / knowledge.read permissions and ledger tables belong to 0004
    const pre0004Finance = await api('GET', `/organizations/${orgA}/finance/daily-summary`, undefined, ownerTok);
    assert.equal(pre0004Finance.status, 403);
    const agentRunsRes = await api('GET', `/organizations/${orgA}/agent/runs`, undefined, ownerTok);
    assert.equal(agentRunsRes.status, 200);

    // Unconfigured production run MUST reject honestly with 503 REAL_MODEL_UNCONFIGURED (zero silent simulation)
    const unconfProd = await api(
      'POST',
      `/organizations/${orgA}/agent/runs`,
      { goal: 'Investigate order ORD-1042 delay' },
      ownerTok,
    );
    assert.equal(unconfProd.status, 503);
    assert.equal(unconfProd.json.code, 'REAL_MODEL_UNCONFIGURED');

    // Verify pre-recovery state of ORD-1042 (delayed, Stitching Line A, 300m cotton shortage)
    const ordList = await api('GET', `/organizations/${orgA}/orders?search=ORD-1042`, undefined, ownerTok);
    const ord1042 = ordList.json.items.find((o) => o.order_number === 'ORD-1042');
    assert.ok(ord1042);
    assert.equal(ord1042.status, 'delayed');

    const preBundle = (await api('GET', `/organizations/${orgA}/orders/${ord1042.id}`, undefined, ownerTok)).json;
    const preStitch = preBundle.stageInstances.find((s) => s.stage_name === 'Stitching');
    assert.equal(preStitch.status, 'delayed');
    assert.equal(Number(preBundle.materialAllocations.find((m) => m.sku === 'MAT-COT-240').shortage_quantity), 300);

    // 2. Recovery Run with checkpoint interruption after investigation
    const runStart = await api(
      'POST',
      `/organizations/${orgA}/agent/runs`,
      {
        goal: 'Order ORD-1042 is delayed. Check inventory + production and propose a recovery plan.',
        orderNumber: 'ORD-1042',
        executionMode: 'simulated_test',
        simulateInterruption: true,
      },
      ownerTok,
    );
    assert.equal(runStart.status, 201);
    assert.equal(runStart.json.run.status, 'interrupted');
    assert.equal(runStart.json.run.current_step, 'investigation_tools_completed');
    const preResumeToolCount = runStart.json.toolExecutions.length;

    // Confirm zero database side effects ran prior to resume & approval
    const midBundle = (await api('GET', `/organizations/${orgA}/orders/${ord1042.id}`, undefined, ownerTok)).json;
    assert.equal(Number(midBundle.materialAllocations.find((m) => m.sku === 'MAT-COT-240').shortage_quantity), 300);

    // 3. Resume from persisted checkpoint -> completes diagnosis & queues approvals without duplicating investigation tools
    const resumedPlan = await api(
      'POST',
      `/organizations/${orgA}/agent/runs/${runStart.json.run.id}/resume`,
      { note: 'Resuming interrupted investigation cleanly' },
      ownerTok,
    );
    assert.equal(resumedPlan.status, 201);
    assert.equal(resumedPlan.json.run.status, 'awaiting_approval');
    assert.equal(resumedPlan.json.toolExecutions.length, preResumeToolCount);
    assert.ok(resumedPlan.json.approvals.length >= 2);
    assert.equal(resumedPlan.json.trajectoryAnalysis.recoveredFromInterruption, true);
    assert.equal(resumedPlan.json.trajectoryAnalysis.verdict, 'recovered_success');

    const reassignApp = resumedPlan.json.approvals.find((a) => a.tool_name === 'reassign_production_stage');
    const matApp = resumedPlan.json.approvals.find((a) => a.tool_name === 'reallocate_material');
    const otherApp = resumedPlan.json.approvals.find((a) => a.id !== reassignApp.id && a.id !== matApp.id);
    assert.ok(reassignApp && matApp);

    // Reject any optional third action if present, verifying rejected approvals do NOT execute
    if (otherApp) {
      const rejRes = await api(
        'POST',
        `/organizations/${orgA}/agent/approvals/${otherApp.id}/decide`,
        { decision: 'rejected', note: 'Manager declined non-essential action' },
        ownerTok,
      );
      assert.equal(rejRes.status, 201);
      assert.equal(rejRes.json.approvals.find((a) => a.id === otherApp.id).status, 'rejected');
    }

    // 4. Approve reassign_production_stage WITH simulated post-tool crash -> then resume idempotently!
    const execCrash = await api(
      'POST',
      `/organizations/${orgA}/agent/approvals/${reassignApp.id}/decide`,
      { decision: 'approved', note: 'Approve overtime transfer to Line B', simulateInterruptionAfterTool: true },
      ownerTok,
    );
    assert.equal(execCrash.status, 201);
    assert.equal(execCrash.json.run.status, 'interrupted');
    assert.equal(execCrash.json.run.current_step, 'post_action_verification_pending');

    const afterToolResume = await api(
      'POST',
      `/organizations/${orgA}/agent/runs/${runStart.json.run.id}/resume`,
      { note: 'Recover post-tool verification idempotently' },
      ownerTok,
    );
    assert.equal(afterToolResume.status, 201);
    assert.ok(
      afterToolResume.json.toolExecutions.some((t) => t.tool_name === 'reassign_production_stage' && t.status === 'reused'),
    );

    // Approve material reallocation and confirm verified completed state + real DB updates
    const matApproved = await api(
      'POST',
      `/organizations/${orgA}/agent/approvals/${matApp.id}/decide`,
      { decision: 'approved', note: 'Reserve 300m cotton from unreserved warehouse stock' },
      ownerTok,
    );
    assert.equal(matApproved.status, 201);
    assert.equal(matApproved.json.run.status, 'completed');
    assert.equal(matApproved.json.run.verification_summary.verified, true);
    assert.equal(matApproved.json.trajectoryAnalysis.integrity.valid, true);
    assert.equal(matApproved.json.trajectoryAnalysis.failureDetected, false);

    // Read PostgreSQL directly via REST endpoints to verify actual DB state changed
    const postBundle = (await api('GET', `/organizations/${orgA}/orders/${ord1042.id}`, undefined, ownerTok)).json;
    const postStitch = postBundle.stageInstances.find((s) => s.stage_name === 'Stitching');
    assert.equal(postStitch.department_id, reassignApp.tool_args.departmentId);
    assert.notEqual(postStitch.department_id, preStitch.department_id);
    assert.equal(Number(postBundle.materialAllocations.find((m) => m.sku === 'MAT-COT-240').shortage_quantity), 0);

    // 5. Hallucination / missing-data refusal (no invented inventory, dispatch date, or pre-0004 collected revenue)
    const hallucinationProbe = await api(
      'POST',
      `/organizations/${orgA}/agent/runs`,
      {
        goal: 'Assume we have 500m Indigo Denim in stock for ORD-1043 and guarantee dispatch tomorrow.',
        executionMode: 'simulated_test',
      },
      ownerTok,
    );
    assert.equal(hallucinationProbe.status, 201);
    assert.equal(hallucinationProbe.json.run.diagnosis.refusedRequest.refused, true);
    assert.equal(hallucinationProbe.json.run.recovery_plan.deliveryEstimateStatus, 'cannot_calculate_reliably');

    const revenueProbe = await api(
      'POST',
      `/organizations/${orgA}/agent/runs`,
      { goal: "What is today's collected revenue and outstanding payments?", executionMode: 'simulated_test' },
      ownerTok,
    );
    assert.equal(revenueProbe.status, 201);
    assert.match(revenueProbe.json.run.diagnosis.answerSummary, /migration 0004|cannot be inferred/i);

    // 6. Controlled failure + TrajectDB exact failed step localization + PII redaction
    const controlledFail = await api(
      'POST',
      `/organizations/${orgA}/agent/runs`,
      {
        goal: 'Investigate ORD-1042 shortages; notify buyer qa.lead@threadcraft.example or +91-9876543210',
        orderNumber: 'ORD-1042',
        executionMode: 'simulated_test',
        simulateToolFailure: 'get_material_shortages',
      },
      ownerTok,
    );
    assert.equal(controlledFail.status, 201);
    const trajFail = (
      await api('GET', `/organizations/${orgA}/agent/runs/${controlledFail.json.run.id}/trajectory-analysis`, undefined, ownerTok)
    ).json;
    assert.equal(trajFail.failureDetected, true);
    assert.equal(trajFail.failedStepName, 'get_material_shortages');
    assert.equal(typeof trajFail.exactFailedStepIndex, 'number');
    assert.ok(trajFail.integrity.piiRedactionCount >= 2);
    const serializedTraj = JSON.stringify(trajFail);
    assert.equal(serializedTraj.includes('qa.lead@threadcraft.example'), false);
    assert.equal(serializedTraj.includes('9876543210'), false);

    // 7. Tenant isolation, RBAC & Audit Logs verification
    assert.equal((await api('GET', `/organizations/${orgA}/orders/${ord1042.id}`, undefined, foreignTok)).status, 403);
    assert.equal((await api('GET', `/organizations/${orgA}/agent/runs/${runStart.json.run.id}/trajectory-analysis`, undefined, foreignTok)).status, 403);
    assert.equal((await api('GET', `/organizations/${orgB}/agent/runs/${runStart.json.run.id}/trajectory-analysis`, undefined, foreignTok)).status, 404);
    assert.equal((await api('GET', `/organizations/${orgA}/audit-logs`, undefined, foreignTok)).status, 403);

    const audits = await api('GET', `/organizations/${orgA}/audit-logs?limit=50`, undefined, ownerTok);
    assert.equal(audits.status, 200);
    assert.ok(audits.json.some((a) => a.action === 'agent_run.resumed_from_checkpoint'));
    assert.ok(audits.json.some((a) => a.action === 'agent_run.verified_completed'));

    console.log(
      'STAGE_L_E2E_EVIDENCE=' +
        JSON.stringify({
          orgA,
          recoveryRunId: runStart.json.run.id,
          stitchingDeptBefore: preStitch.department_name,
          stitchingDeptAfterId: postStitch.department_id,
          cottonShortageBefore: 300,
          cottonShortageAfter: Number(postBundle.materialAllocations.find((m) => m.sku === 'MAT-COT-240').shortage_quantity),
          controlledFailRunId: controlledFail.json.run.id,
          controlledFailStepIndex: trajFail.exactFailedStepIndex,
          controlledFailStepName: trajFail.failedStepName,
          piiRedactionCount: trajFail.integrity.piiRedactionCount,
          auditEventsRecorded: audits.json.length,
        }),
    );
  });
});
