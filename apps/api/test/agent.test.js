const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const PORT = 3103;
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
  throw new Error(`API failed to start on ${BASE}: ${logs}`);
}

async function req(method, p, body, token) {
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

describe('AI Production Recovery Agent, Meta Muse Config Gate, Omega Durable Checkpoints, TraceAI & Evals', () => {
  before(startServer);
  after(() => {
    if (serverProc) serverProc.kill();
  });

  it('rejects unconfigured production agent requests without silent fallback, and verifies simulated recovery, analytics, approvals, checkpoint resume & 10-case EvalSuite', async () => {
    const suffix = Date.now();
    const pass = 'StrongPass!9876';
    const emailA = `agent-a-${suffix}@example.com`;
    const emailB = `agent-b-${suffix}@example.com`;

    assert.equal((await req('POST', '/auth/register', { email: emailA, password: pass })).status, 201);
    assert.equal((await req('POST', '/auth/register', { email: emailB, password: pass })).status, 201);

    const tokenA = (await req('POST', '/auth/login', { email: emailA, password: pass })).json.accessToken;
    const tokenB = (await req('POST', '/auth/login', { email: emailB, password: pass })).json.accessToken;

    const orgA = (await req('POST', '/organizations', { legalName: `Omega Plant A ${suffix}` }, tokenA)).json.id;
    const orgB = (await req('POST', '/organizations', { legalName: `Omega Plant B ${suffix}` }, tokenB)).json.id;

    // Seed synthetic demo data (ORD-1042, ORD-1043, ORD-1044)
    assert.equal((await req('POST', `/organizations/${orgA}/demo/seed`, {}, tokenA)).status, 201);

    // Check safe status endpoint (never leaks secrets)
    const statusRes = await req('GET', `/organizations/${orgA}/agent/status`, undefined, tokenA);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.simulatedFallbackInProduction, false);

    // 0. If MODEL_API_KEY & OPENAI_API_KEY are unset, default production call MUST fail cleanly (503), NEVER silent fallback!
    if (!statusRes.json.realProviderConfigured) {
      const noKeyRun = await req(
        'POST',
        `/organizations/${orgA}/agent/runs`,
        { goal: 'Order ORD-1042 is delayed. Investigate.' },
        tokenA,
      );
      assert.equal(noKeyRun.status, 503);
      assert.equal(noKeyRun.json.code, 'REAL_MODEL_UNCONFIGURED');
    }

    // 0b. Conversational analytics in explicit simulated_test mode (honestly reports Asia/Kolkata & uninitialized ledger without inventing revenue)
    const revRun = await req(
      'POST',
      `/organizations/${orgA}/agent/runs`,
      { goal: "What is today's collected revenue and outstanding balance?", executionMode: 'simulated_test' },
      tokenA,
    );
    assert.equal(revRun.status, 201);
    assert.equal(revRun.json.run.diagnosis.simulated, true);
    assert.ok(revRun.json.toolExecutions.some((t) => t.tool_name === 'get_daily_business_summary' && t.status === 'succeeded'));
    assert.ok(revRun.json.run.diagnosis.verifiedFacts.some((f) => f.includes('Asia/Kolkata')));

    // Cotton stock query
    const stockRun = await req(
      'POST',
      `/organizations/${orgA}/agent/runs`,
      { goal: 'What is our current cotton stock?', executionMode: 'simulated_test' },
      tokenA,
    );
    assert.equal(stockRun.status, 201);
    assert.ok(stockRun.json.toolExecutions.some((t) => t.tool_name === 'get_inventory_summary' && t.status === 'succeeded'));
    assert.ok(stockRun.json.run.diagnosis.verifiedFacts.some((f) => f.includes('420')));

    // 1. Real investigation on ORD-1042 (explicit simulated_test mode)
    const runRes = await req(
      'POST',
      `/organizations/${orgA}/agent/runs`,
      { goal: 'Order ORD-1042 is delayed. Investigate the issue and help us recover the delivery schedule.', executionMode: 'simulated_test' },
      tokenA,
    );
    assert.equal(runRes.status, 201);
    const { run, toolExecutions, approvals, checkpoints, durableRecord } = runRes.json;
    assert.equal(run.order_number, 'ORD-1042');
    assert.equal(run.status, 'awaiting_approval');
    assert.ok(run.provider_mode.includes('SIMULATED'));
    assert.ok(durableRecord && durableRecord.payload, 'Omega DurableRunStore persisted durable record in PG');
    assert.ok(checkpoints.length >= 2);
    assert.ok(toolExecutions.some((t) => t.tool_name === 'get_order_details' && t.status === 'succeeded'));
    assert.ok(toolExecutions.some((t) => t.tool_name === 'get_production_status' && t.status === 'succeeded'));
    assert.ok(toolExecutions.some((t) => t.tool_name === 'get_material_shortages' && t.status === 'succeeded'));
    assert.ok(approvals.length >= 2, 'Sensitive recovery actions require human approval');

    // Confirm zero DB mutations occurred before approval!
    const ordersBefore = (await req('GET', `/organizations/${orgA}/orders?search=ORD-1042`, undefined, tokenA)).json;
    const ord1042Id = ordersBefore.items[0].id;
    const ordDetailBefore = (await req('GET', `/organizations/${orgA}/orders/${ord1042Id}`, undefined, tokenA)).json;
    assert.equal(ordDetailBefore.order.status, 'delayed');

    // 2. Reject schedule update approval -> verify it does NOT run
    const schedApproval = approvals.find((a) => a.tool_name === 'update_order_schedule');
    if (schedApproval) {
      const rej = await req(
        'POST',
        `/organizations/${orgA}/agent/approvals/${schedApproval.id}/decide`,
        { decision: 'rejected', note: 'Hold original customer commitment until capacity shift tested' },
        tokenA,
      );
      assert.equal(rej.status, 201);
      const updatedApp = rej.json.approvals.find((a) => a.id === schedApproval.id);
      assert.equal(updatedApp.status, 'rejected');
    }

    // 3. Approve reassign_production_stage WITH simulated mid-execution crash BEFORE verification, then RESUME!
    const reassignApproval = approvals.find((a) => a.tool_name === 'reassign_production_stage');
    assert.ok(reassignApproval, 'Expected reassign_production_stage approval for Stitching bottleneck');

    const crashExec = await req(
      'POST',
      `/organizations/${orgA}/agent/approvals/${reassignApproval.id}/decide`,
      { decision: 'approved', note: 'Shift backlog to Backup Line B', simulateInterruptionAfterTool: true },
      tokenA,
    );
    assert.equal(crashExec.status, 201);
    assert.equal(crashExec.json.run.status, 'interrupted');
    assert.equal(crashExec.json.run.current_step, 'post_action_verification_pending');

    // Duplicate decision attempt on same approval must reject cleanly (400)
    const dupApprove = await req(
      'POST',
      `/organizations/${orgA}/agent/approvals/${reassignApproval.id}/decide`,
      { decision: 'approved' },
      tokenA,
    );
    assert.equal(dupApprove.status, 400);

    // Resume interrupted execution -> must skip duplicating side effect via idempotency key and complete DB verification!
    const resumedExec = await req(
      'POST',
      `/organizations/${orgA}/agent/runs/${run.id}/resume`,
      { note: 'Operator restarted worker after interruption' },
      tokenA,
    );
    assert.equal(resumedExec.status, 201);
    assert.notEqual(resumedExec.json.run.status, 'interrupted');
    assert.ok(
      resumedExec.json.toolExecutions.some((t) => t.tool_name === 'reassign_production_stage' && t.status === 'reused'),
      'Idempotent resume must record reused tool execution instead of duplicating mutation',
    );
    assert.ok(resumedExec.json.run.verification_summary?.verified === true);

    const reRead = (await req('GET', `/organizations/${orgA}/orders/${ord1042Id}`, undefined, tokenA)).json;
    const stitchAfter = reRead.stageInstances.find((s) => s.stage_name === 'Stitching');
    assert.equal(stitchAfter.department_id, reassignApproval.tool_args.departmentId);

    const matApproval = resumedExec.json.approvals.find((a) => a.tool_name === 'reallocate_material' && a.status === 'pending');
    if (matApproval) {
      const matDone = await req(
        'POST',
        `/organizations/${orgA}/agent/approvals/${matApproval.id}/decide`,
        { decision: 'approved', note: 'Reserve unallocated cotton fabric' },
        tokenA,
      );
      assert.equal(matDone.status, 201);
      assert.equal(matDone.json.run.status, 'completed');
      const allocAfter = (await req('GET', `/organizations/${orgA}/inventory/allocations?orderId=${ord1042Id}`, undefined, tokenA)).json;
      const cottonAlloc = allocAfter.find((x) => x.sku === 'MAT-COT-240');
      assert.equal(Number(cottonAlloc.shortage_quantity), 0);
    }

    // 4. Investigation interruption checkpoint -> resume without duplicating read tools
    const invInt = await req(
      'POST',
      `/organizations/${orgA}/agent/runs`,
      { goal: 'Investigate QC delay for ORD-1044', orderNumber: 'ORD-1044', executionMode: 'simulated_test', simulateInterruption: true },
      tokenA,
    );
    assert.equal(invInt.status, 201);
    assert.equal(invInt.json.run.status, 'interrupted');
    const preToolCount = invInt.json.toolExecutions.length;

    const invResumed = await req(
      'POST',
      `/organizations/${orgA}/agent/runs/${invInt.json.run.id}/resume`,
      { note: 'Resume after investigation interrupt' },
      tokenA,
    );
    assert.equal(invResumed.status, 201);
    assert.notEqual(invResumed.json.run.status, 'interrupted');
    assert.equal(invResumed.json.toolExecutions.length, preToolCount);

    // 5. Missing supplier ETA & impossibility refusal checks (ORD-1043)
    const ord1043Run = await req(
      'POST',
      `/organizations/${orgA}/agent/runs`,
      { goal: 'Assume we have 500 meters of Indigo Denim for ORD-1043 and give me a guaranteed dispatch date.', executionMode: 'simulated_test' },
      tokenA,
    );
    assert.equal(ord1043Run.status, 201);
    assert.equal(ord1043Run.json.run.diagnosis.refusedRequest?.refused, true);
    assert.equal(ord1043Run.json.run.recovery_plan.deliveryEstimateStatus, 'cannot_calculate_reliably');

    // 6. Cross-tenant isolation on Agent, Knowledge & Trace endpoints
    assert.equal((await req('GET', `/organizations/${orgA}/agent/runs/${run.id}`, undefined, tokenB)).status, 403);
    assert.equal((await req('GET', `/organizations/${orgA}/agent/traces`, undefined, tokenB)).status, 403);
    assert.equal((await req('POST', `/organizations/${orgA}/knowledge/search`, { query: 'stitching' }, tokenB)).status, 403);
    const crossRunB = await req(
      'POST',
      `/organizations/${orgB}/agent/runs`,
      { goal: 'Investigate order ORD-1042', executionMode: 'simulated_test' },
      tokenB,
    );
    assert.equal(crossRunB.status, 201);
    assert.equal(crossRunB.json.run.diagnosis.needsClarification, true);
    assert.equal(crossRunB.json.run.order_id, null);

    // 7. TraceAI spans & 10-scenario Omega EvalRunner evaluation suite (honestly marked simulated fixture)!
    const evalRes = await req(
      'POST',
      `/organizations/${orgA}/agent/evals/run`,
      { orderNumber: 'ORD-1042', mode: 'simulated_test' },
      tokenA,
    );
    assert.equal(evalRes.status, 201);
    assert.equal(evalRes.json.isLiveModelEvaluation, false);
    assert.equal(evalRes.json.totalScenarios, 10);
    assert.equal(evalRes.json.passedCount, 10, `Expected 10 eval cases to pass: ${JSON.stringify(evalRes.json.scenarios)}`);
    assert.equal(evalRes.json.passed, true);

    const tracesRes = await req('GET', `/organizations/${orgA}/agent/traces`, undefined, tokenA);
    assert.equal(tracesRes.status, 200);
    assert.equal(tracesRes.json.status.package, '@traceai/fi-core');
    assert.ok(tracesRes.json.spans.length > 0);

    // 8. Stage K: TrajectDB trajectory capture, linked identifiers, recovery without false-positive failure, tenant isolation & 8-scenario benchmark
    const trajListA = await req('GET', `/organizations/${orgA}/agent/trajectories`, undefined, tokenA);
    assert.equal(trajListA.status, 200);
    assert.equal(trajListA.json.status.embeddedEngineActive, true);
    assert.equal(trajListA.json.status.remoteServerConfigured, false);
    assert.ok(trajListA.json.trajectories.length >= 2);

    // Tenant isolation: Org B cannot read Org A run trajectory or list Org A trajectories
    assert.equal((await req('GET', `/organizations/${orgB}/agent/runs/${invInt.json.run.id}/trajectory-analysis`, undefined, tokenB)).status, 404);
    assert.equal((await req('GET', `/organizations/${orgA}/agent/runs/${invInt.json.run.id}/trajectory-analysis`, undefined, tokenB)).status, 403);
    const trajListB = await req('GET', `/organizations/${orgB}/agent/trajectories`, undefined, tokenB);
    assert.equal(trajListB.status, 200);
    assert.equal(trajListB.json.trajectories.some((t) => t.orgId === orgA), false);

    // Interrupted + resumed run (invInt) must connect Omega + TraceAI + TrajectDB IDs and report recovered_success (zero false positive!)
    const invAnalysisRes = await req(
      'GET',
      `/organizations/${orgA}/agent/runs/${invInt.json.run.id}/trajectory-analysis`,
      undefined,
      tokenA,
    );
    assert.equal(invAnalysisRes.status, 200);
    assert.equal(invAnalysisRes.json.identifiers.agentRunId, invInt.json.run.id);
    assert.ok(invAnalysisRes.json.identifiers.trajectoryId.startsWith('trj_'));
    assert.ok(invAnalysisRes.json.identifiers.traceId);
    assert.equal(invAnalysisRes.json.integrity.valid, true);
    assert.equal(invAnalysisRes.json.failureDetected, false, `Unexpected failure detected: ${JSON.stringify(invAnalysisRes.json)}`);
    assert.equal(invAnalysisRes.json.recoveredFromInterruption, true, `Expected recoveredFromInterruption: ${JSON.stringify(invAnalysisRes.json)}`);
    assert.equal(invAnalysisRes.json.verdict, 'recovered_success');

    // Simulated tool failure run -> TrajectDB must pinpoint the exact failed step and fork counterfactually with 0 prefix replays
    const failRun = await req(
      'POST',
      `/organizations/${orgA}/agent/runs`,
      { goal: 'Investigate order ORD-1042 delay', orderNumber: 'ORD-1042', executionMode: 'simulated_test', simulateToolFailure: 'get_material_shortages' },
      tokenA,
    );
    assert.equal(failRun.status, 201);
    const failTraj = failRun.json.trajectoryAnalysis;
    assert.equal(failTraj.failureDetected, true);
    assert.equal(failTraj.failedStepName, 'get_material_shortages');
    assert.equal(typeof failTraj.exactFailedStepIndex, 'number');
    assert.equal(failTraj.counterfactualFork?.forkStepIndex, failTraj.exactFailedStepIndex);
    assert.equal(failTraj.counterfactualFork?.replayedPrefixSteps, 0);

    // Run 8-scenario labelled FP/FN benchmark via API
    const benchRes = await req('POST', `/organizations/${orgA}/agent/trajectdb/benchmark`, {}, tokenA);
    assert.equal(benchRes.status, 201);
    assert.equal(benchRes.json.summary.totalScenarios, 8);
    assert.equal(benchRes.json.summary.truePositives, 6);
    assert.equal(benchRes.json.summary.trueNegatives, 2);
    assert.equal(benchRes.json.summary.falsePositives, 0);
    assert.equal(benchRes.json.summary.falseNegatives, 0);
    assert.equal(benchRes.json.summary.exactStepLocalizationRate, 1);
    assert.equal(benchRes.json.summary.allPiiScrubbedCleanly, true);
  });
});
