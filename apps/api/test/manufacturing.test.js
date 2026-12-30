const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const PORT = 3102;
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

describe('Manufacturing Core Domain API & RLS Isolation', () => {
  before(startServer);
  after(() => {
    if (serverProc) serverProc.kill();
  });

  it('enforces workflows, orders, inventory, partial production, QC gates, and tenant isolation', async () => {
    const suffix = Date.now();
    const pass = 'StrongPass!9876';
    const emailA = `mfg-a-${suffix}@example.com`;
    const emailB = `mfg-b-${suffix}@example.com`;

    assert.equal((await req('POST', '/auth/register', { email: emailA, password: pass })).status, 201);
    assert.equal((await req('POST', '/auth/register', { email: emailB, password: pass })).status, 201);

    const loginA = await req('POST', '/auth/login', { email: emailA, password: pass });
    const loginB = await req('POST', '/auth/login', { email: emailB, password: pass });
    assert.equal(loginA.status, 200);
    assert.equal(loginB.status, 200);
    const tokenA = loginA.json.accessToken;
    const tokenB = loginB.json.accessToken;

    const orgA = (await req('POST', '/organizations', { legalName: `Apparel Plant A ${suffix}` }, tokenA)).json.id;
    const orgB = (await req('POST', '/organizations', { legalName: `Apparel Plant B ${suffix}` }, tokenB)).json.id;
    assert.ok(orgA && orgB);

    // Demo seed + idempotent rerun check
    const seed1 = await req('POST', `/organizations/${orgA}/demo/seed`, {}, tokenA);
    assert.equal(seed1.status, 201);
    assert.equal(seed1.json.synthetic, true);
    assert.equal(seed1.json.alreadySeeded, false);

    const seed2 = await req('POST', `/organizations/${orgA}/demo/seed`, {}, tokenA);
    assert.equal(seed2.status, 201);
    assert.equal(seed2.json.alreadySeeded, true);

    // Dashboard reflects seeded delayed/shortage/QC issues
    const dash = await req('GET', `/organizations/${orgA}/dashboard`, undefined, tokenA);
    assert.equal(dash.status, 200);
    assert.ok(dash.json.orders.delayed_orders >= 1);
    assert.ok(dash.json.inventory.open_shortages >= 1);
    assert.ok(dash.json.quality.open_quality_issues >= 1);

    // Workflow creation + cycle rejection + safe stage reorder
    const depts = await req('GET', `/organizations/${orgA}/departments`, undefined, tokenA);
    const cutDept = depts.json.find((d) => d.code === 'CUT');
    const stDept = depts.json.find((d) => d.code === 'STITCH-A');

    const wfRes = await req(
      'POST',
      `/organizations/${orgA}/production-workflows`,
      {
        name: `Custom Knit Flow ${suffix}`,
        industry: 'apparel',
        stages: [
          { code: 'CUT', name: 'Cutting', position: 1, departmentId: cutDept.id, needsQc: false },
          { code: 'STITCH', name: 'Stitching', position: 2, departmentId: stDept.id, needsQc: true },
        ],
      },
      tokenA,
    );
    assert.equal(wfRes.status, 201);
    const wfId = wfRes.json.id;
    const [wfCut, wfStitch] = wfRes.json.stages;

    // Add dependency CUT -> STITCH, then test cycle STITCH -> CUT rejection
    const depOk = await req(
      'POST',
      `/organizations/${orgA}/production-workflows/${wfId}/dependencies`,
      { stageId: wfStitch.id, dependsOnStageId: wfCut.id },
      tokenA,
    );
    assert.equal(depOk.status, 201);

    const depCycle = await req(
      'POST',
      `/organizations/${orgA}/production-workflows/${wfId}/dependencies`,
      { stageId: wfCut.id, dependsOnStageId: wfStitch.id },
      tokenA,
    );
    assert.equal(depCycle.status, 400);

    // Safe deferred position swap reorder
    const reordered = await req(
      'POST',
      `/organizations/${orgA}/production-workflows/${wfId}/stages/reorder`,
      { stageIds: [wfStitch.id, wfCut.id] },
      tokenA,
    );
    assert.equal(reordered.status, 201);
    assert.equal(reordered.json[0].id, wfStitch.id);
    // Swap back cleanly for CUT -> STITCH test flow
    await req(
      'POST',
      `/organizations/${orgA}/production-workflows/${wfId}/stages/reorder`,
      { stageIds: [wfCut.id, wfStitch.id] },
      tokenA,
    );

    // Create Order + Material + Shortage + Batch + Partial Production + QC Gate + Dispatch Block
    const matRes = await req(
      'POST',
      `/organizations/${orgA}/inventory/materials`,
      {
        sku: `TEST-FAB-${suffix}`,
        name: 'Test Organic Rib',
        unitOfMeasurement: 'meters',
        initialAvailableQuantity: 50,
      },
      tokenA,
    );
    assert.equal(matRes.status, 201);
    const matId = matRes.json.material.id;

    const orderRes = await req(
      'POST',
      `/organizations/${orgA}/orders`,
      {
        orderNumber: `ORD-TEST-${suffix}`,
        buyerName: 'Northline Apparel',
        productDescription: 'Test Polo Batch',
        quantity: 100,
        priority: 'high',
        workflowId: wfId,
      },
      tokenA,
    );
    assert.equal(orderRes.status, 201);
    const orderId = orderRes.json.order.id;

    // Allocate 80 when only 50 available => 50 reserved, 30 shortage
    const allocRes = await req(
      'POST',
      `/organizations/${orgA}/inventory/allocations`,
      { orderId, materialId: matId, requiredQuantity: 80 },
      tokenA,
    );
    assert.equal(allocRes.status, 201);
    assert.equal(Number(allocRes.json.reserved_quantity), 50);
    assert.equal(Number(allocRes.json.shortage_quantity), 30);

    // Receive 40 => stock increases, then allocate again => 0 shortage
    const recRes = await req(
      'POST',
      `/organizations/${orgA}/inventory/receipts`,
      { materialId: matId, receiptNumber: `REC-${suffix}`, expectedQuantity: 40, receivedQuantity: 40 },
      tokenA,
    );
    assert.equal(recRes.status, 201);
    const alloc2 = await req(
      'POST',
      `/organizations/${orgA}/inventory/allocations`,
      { orderId, materialId: matId, requiredQuantity: 80 },
      tokenA,
    );
    assert.equal(alloc2.status, 201);
    assert.equal(Number(alloc2.json.reserved_quantity), 80);
    assert.equal(Number(alloc2.json.shortage_quantity), 0);

    // Start Production Batch
    const batchRes = await req(
      'POST',
      `/organizations/${orgA}/production/batches`,
      { orderId, workflowId: wfId },
      tokenA,
    );
    assert.equal(batchRes.status, 201);
    const batchId = batchRes.json.batch.id;
    const [cutInst, stitchInst] = batchRes.json.stageInstances;

    // Cannot dispatch while stages incomplete
    const badDispatch = await req(
      'PATCH',
      `/organizations/${orgA}/orders/${orderId}`,
      { status: 'dispatched' },
      tokenA,
    );
    assert.equal(badDispatch.status, 400);

    // Cannot start Stitching while dependency Cutting is incomplete
    const blockedStitch = await req(
      'POST',
      `/organizations/${orgA}/production/stages/${stitchInst.id}/progress`,
      { status: 'in_progress' },
      tokenA,
    );
    assert.equal(blockedStitch.status, 400);

    // Partial update on Cutting with idempotency key
    const pKey = `cut-part1-${suffix}`;
    const cutPart1 = await req(
      'POST',
      `/organizations/${orgA}/production/stages/${cutInst.id}/progress`,
      { completedDelta: 60, idempotencyKey: pKey, notes: 'First shift cutting' },
      tokenA,
    );
    assert.equal(cutPart1.status, 201);
    assert.equal(cutPart1.json.stageInstance.completed_quantity, 60);

    // Replaying same idempotencyKey must NOT double-count 60 -> 120
    const cutReplay = await req(
      'POST',
      `/organizations/${orgA}/production/stages/${cutInst.id}/progress`,
      { completedDelta: 60, idempotencyKey: pKey },
      tokenA,
    );
    assert.equal(cutReplay.status, 201);
    assert.equal(cutReplay.json.idempotentReuse, true);
    assert.equal(cutReplay.json.stageInstance.completed_quantity, 60);

    // Complete remaining 40 on Cutting
    const cutPart2 = await req(
      'POST',
      `/organizations/${orgA}/production/stages/${cutInst.id}/progress`,
      { completedDelta: 40 },
      tokenA,
    );
    assert.equal(cutPart2.status, 201);
    assert.equal(cutPart2.json.stageInstance.status, 'completed');

    // Advance batch -> Stitching activates
    const adv = await req('POST', `/organizations/${orgA}/production/batches/${batchId}/advance`, {}, tokenA);
    assert.equal(adv.status, 201);
    assert.equal(adv.json.advancedTo.id, stitchInst.id);

    // Completing Stitching (needs_qc=true) before passed QC must fail!
    const failNoQc = await req(
      'POST',
      `/organizations/${orgA}/production/stages/${stitchInst.id}/progress`,
      { completedDelta: 100, status: 'completed' },
      tokenA,
    );
    assert.equal(failNoQc.status, 400);

    // Record QC rework first, then record passed QC -> unlocks completion
    const qcRework = await req(
      'POST',
      `/organizations/${orgA}/quality-checks`,
      {
        stageInstanceId: stitchInst.id,
        inspectorName: 'QC Lead',
        inspectedQuantity: 100,
        passedQuantity: 90,
        rejectedQuantity: 0,
        reworkQuantity: 10,
        defects: [{ defectCode: 'SEAM-LOOSE', description: 'Loose lockstitch', severity: 'major', quantity: 10 }],
      },
      tokenA,
    );
    assert.equal(qcRework.status, 201);
    assert.equal(qcRework.json.check.status, 'rework_required');

    const qcPass = await req(
      'POST',
      `/organizations/${orgA}/quality-checks`,
      {
        stageInstanceId: stitchInst.id,
        inspectorName: 'QC Lead',
        inspectedQuantity: 100,
        passedQuantity: 100,
        rejectedQuantity: 0,
        reworkQuantity: 0,
        status: 'passed',
      },
      tokenA,
    );
    assert.equal(qcPass.status, 201);
    assert.equal(qcPass.json.check.status, 'passed');

    const stitchDone = await req(
      'POST',
      `/organizations/${orgA}/production/stages/${stitchInst.id}/progress`,
      { completedDelta: 100, status: 'completed' },
      tokenA,
    );
    assert.equal(stitchDone.status, 201);
    assert.equal(stitchDone.json.stageInstance.status, 'completed');

    // Now order can be marked ready_for_dispatch
    const okDispatch = await req(
      'PATCH',
      `/organizations/${orgA}/orders/${orderId}`,
      { status: 'ready_for_dispatch' },
      tokenA,
    );
    assert.equal(okDispatch.status, 200);
    assert.equal(okDispatch.json.status, 'ready_for_dispatch');

    // Cross-tenant isolation checks (Tenant B blocked from Tenant A manufacturing routes)
    assert.equal((await req('GET', `/organizations/${orgA}/orders`, undefined, tokenB)).status, 403);
    assert.equal((await req('GET', `/organizations/${orgA}/inventory/shortages`, undefined, tokenB)).status, 403);
    assert.equal((await req('GET', `/organizations/${orgA}/production/delayed-stages`, undefined, tokenB)).status, 403);
    assert.equal((await req('GET', `/organizations/${orgA}/quality-checks`, undefined, tokenB)).status, 403);
    assert.equal((await req('GET', `/organizations/${orgA}/audit-logs`, undefined, tokenB)).status, 403);
  });
});
