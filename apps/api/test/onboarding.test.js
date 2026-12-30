const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const PORT = 3105;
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
  throw new Error(`Onboarding API server failed to start on ${BASE}: ${logs}`);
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

describe('Enterprise Company Onboarding Flow & Persistence (PostgreSQL 16 + RLS)', () => {
  before(startServer);
  after(() => {
    if (serverProc) serverProc.kill();
  });

  it('persists drafts, supports Apparel 12-stage & non-Apparel workflows, initializes idempotently, assigns RBAC roles, isolates tenants, and powers real Dashboard data', async () => {
    const ts = Date.now();
    const pass = 'Onboard!Pass123';
    const ownerEmail = `onb-owner-${ts}@factory.example`;
    const prodMgrEmail = `onb-prodmgr-${ts}@factory.example`;
    const foreignEmail = `onb-foreign-${ts}@rival.example`;

    assert.equal((await req('POST', '/auth/register', { email: ownerEmail, password: pass })).status, 201);
    assert.equal((await req('POST', '/auth/register', { email: prodMgrEmail, password: pass })).status, 201);
    assert.equal((await req('POST', '/auth/register', { email: foreignEmail, password: pass })).status, 201);

    const ownerTok = (await req('POST', '/auth/login', { email: ownerEmail, password: pass })).json.accessToken;
    const prodMgrTok = (await req('POST', '/auth/login', { email: prodMgrEmail, password: pass })).json.accessToken;
    const foreignTok = (await req('POST', '/auth/login', { email: foreignEmail, password: pass })).json.accessToken;

    // 1. Inspect onboarding industry templates (non-apparel + apparel 12-stage)
    const tplRes = await req('GET', '/organizations/onboarding/templates', undefined, ownerTok);
    assert.equal(tplRes.status, 200);
    const apparelTpl = tplRes.json.industries.find((i) => i.industryKey === 'apparel');
    const plasticsTpl = tplRes.json.industries.find((i) => i.industryKey === 'plastics');
    assert.ok(apparelTpl && plasticsTpl);
    assert.equal(apparelTpl.stages.length, 12);
    assert.equal(apparelTpl.stages[0].name, 'Order Received');
    assert.equal(apparelTpl.stages[apparelTpl.stages.length - 1].name, 'Dispatch');

    // 2. Draft save & resume across logins (when org exists prior to completion)
    const draftOrgRes = await req('POST', '/organizations', { legalName: `Apparel Draft Org ${ts}` }, ownerTok);
    assert.equal(draftOrgRes.status, 201);
    const orgApparelId = draftOrgRes.json.id;

    const initialGet = await req('GET', `/organizations/${orgApparelId}/onboarding`, undefined, ownerTok);
    assert.equal(initialGet.status, 200);
    assert.equal(initialGet.json.onboarding.status, 'not_started');

    const draftPut = await req(
      'PUT',
      `/organizations/${orgApparelId}/onboarding/draft`,
      {
        currentStep: 4,
        completedSteps: [1, 2, 3],
        companyProfile: { companyName: `Apex Stitchers ${ts}`, country: 'India', state: 'Tamil Nadu' },
        manufacturingProfile: { industryKey: 'apparel', manufacturingModel: 'make_to_order', productsManufactured: 'Cotton Hoodies' },
      },
      ownerTok,
    );
    assert.equal(draftPut.status, 200);
    assert.equal(draftPut.json.onboarding.status, 'in_progress');
    assert.equal(draftPut.json.onboarding.currentStep, 4);

    // Simulate user logging back in from a fresh session and hydrating draft
    const reloginTok = (await req('POST', '/auth/login', { email: ownerEmail, password: pass })).json.accessToken;
    const resumedState = await req('GET', `/organizations/${orgApparelId}/onboarding`, undefined, reloginTok);
    assert.equal(resumedState.status, 200);
    assert.equal(resumedState.json.onboarding.currentStep, 4);
    assert.equal(resumedState.json.onboarding.draft.companyProfile.companyName, `Apex Stitchers ${ts}`);

    // 3. Complete Apparel Step 9 Initialization with customized stages, low-stock threshold material, and team invites
    const customStages = [
      ...apparelTpl.stages.map((s, idx) => ({ ...s, position: idx + 1 })),
      {
        code: 'CUSTOM_WASH',
        name: 'Bio-Wash Finish',
        position: 13,
        departmentCode: 'FINISHING',
        departmentName: 'Thread Trimming & Finishing',
        slaHours: 10,
        required: true,
        needsQc: true,
        requiresApproval: true,
      },
    ];
    const apparelInitPayload = {
      idempotencyKey: `init-apparel-${ts}`,
      companyProfile: {
        companyName: `Apex Stitchers ${ts}`,
        legalName: `Apex Stitchers Apparel Pvt Ltd ${ts}`,
        businessType: 'OEM / Export House',
        industry: 'Apparel & Garments',
        country: 'India',
        state: 'Tamil Nadu',
        gstin: '33AABCA1234K1Z5',
        contactEmail: 'ops@apexstitchers.example',
        contactPhone: '+91-9876500001',
        employeeCount: 180,
        locationCount: 2,
        factoryAddresses: [
          { name: 'Tiruppur Unit A', code: 'UNIT-TPR-1', address: 'Plot 12 Avinashi Rd', isPrimary: true },
          { name: 'Tiruppur Unit B', code: 'UNIT-TPR-2', address: 'Plot 45 Kangayam Rd', isPrimary: false },
        ],
      },
      manufacturingProfile: {
        industryKey: 'apparel',
        productsManufactured: 'Cotton Hoodies & Knit Tees',
        productCategories: ['Hoodies', 'Tees'],
        manufacturingModel: 'make_to_order',
        monthlyProductionCapacity: 25000,
        capacityUnit: 'pcs',
        averageOrderVolume: 1200,
        productionLinesCount: 4,
      },
      workflowConfig: {
        name: 'Apex Custom 13-Stage Pipeline',
        industry: 'apparel',
        stages: customStages,
      },
      departmentsWorkforce: {
        departments: apparelTpl.suggestedDepartments.map((d) => ({
          name: d.name,
          code: d.code,
          unitCode: 'UNIT-TPR-1',
          workerCount: d.defaultWorkers,
          supervisorName: 'Line Supervisor',
          dailyCapacityUnits: d.defaultDailyCapacity,
        })),
        machines: [
          { name: '4-Thread Overlock', code: 'OVL-1', departmentCode: 'OVERLOCK', quantity: 14, capacity: '100 pcs/hr' },
        ],
        shifts: [
          { name: 'Morning', startTime: '08:00', endTime: '16:30' },
          { name: 'Evening', startTime: '16:30', endTime: '01:00' },
        ],
        workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
        workingHoursPerDay: 8,
      },
      inventorySetup: {
        categories: ['Fabric', 'Trims'],
        materials: [
          {
            sku: 'FAB-FLEECE-320',
            name: '320 GSM Fleece Cotton',
            category: 'Fabric',
            unitOfMeasurement: 'meters',
            currentStock: 40,
            minimumThreshold: 150,
            storageLocation: 'Bay A2',
          },
        ],
      },
      businessConfig: {
        defaultCurrency: 'INR',
        taxSystem: 'GST',
        defaultTaxRatePercent: 5,
        invoicePrefix: 'APX-',
        paymentTermsDays: 30,
        acceptedPaymentMethods: ['Bank Transfer', 'Letter of Credit (LC)'],
        orderNumberFormat: 'APX-{YYYY}-{SEQ}',
      },
      teamSetup: {
        invites: [
          { email: prodMgrEmail, fullName: 'Factory Production Manager', roleName: 'Production Manager' },
          { email: `unregistered-${ts}@factory.example`, fullName: 'Pending Storekeeper', roleName: 'Inventory Manager' },
        ],
      },
    };

    const initApparelRes = await req(
      'POST',
      `/organizations/${orgApparelId}/onboarding/initialize`,
      apparelInitPayload,
      reloginTok,
    );
    assert.equal(initApparelRes.status, 201);
    assert.equal(initApparelRes.json.idempotentReuse, false);
    assert.equal(initApparelRes.json.state.onboarding.status, 'completed');
    assert.equal(initApparelRes.json.state.counts.units_count, 2);
    assert.equal(initApparelRes.json.state.counts.materials_count, 1);

    // Retry same initialization -> MUST be idempotent (no duplicate workflows, units, stock movements, or records!)
    const retryInit = await req(
      'POST',
      `/organizations/${orgApparelId}/onboarding/initialize`,
      apparelInitPayload,
      reloginTok,
    );
    assert.equal(retryInit.status, 201);
    assert.equal(retryInit.json.idempotentReuse, true);
    assert.equal(retryInit.json.state.counts.units_count, 2);
    assert.equal(retryInit.json.state.counts.workflows_count, 1);

    // Verify configured workflow persisted cleanly with 13 custom stages
    const wfs = await req('GET', `/organizations/${orgApparelId}/production-workflows`, undefined, reloginTok);
    assert.equal(wfs.status, 200);
    assert.equal(wfs.json.length, 1);
    assert.equal(wfs.json[0].stages.length, 13);
    assert.equal(wfs.json[0].stages[12].name, 'Bio-Wash Finish');

    // Verify real Dashboard data on empty orders org (no fake KPIs; real low-stock & departments!)
    const dash = await req('GET', `/organizations/${orgApparelId}/dashboard`, undefined, reloginTok);
    assert.equal(dash.status, 200);
    assert.equal(dash.json.orders.total_orders, 0);
    assert.equal(dash.json.orders.active_orders, 0);
    assert.equal(dash.json.lowStockMaterials.length, 1);
    assert.equal(dash.json.lowStockMaterials[0].sku, 'FAB-FLEECE-320');
    assert.equal(Number(dash.json.lowStockMaterials[0].available_quantity), 40);
    assert.ok(dash.json.departmentStatus.length >= 10);
    assert.equal(dash.json.organizationProfile.onboardingStatus, 'completed');
    assert.equal(dash.json.organizationProfile.companyProfile.companyName, `Apex Stitchers ${ts}`);

    // Verify Production Manager invite activated immediately in DB with RBAC enforcement
    const pmDash = await req('GET', `/organizations/${orgApparelId}/dashboard`, undefined, prodMgrTok);
    assert.equal(pmDash.status, 200);
    const pmOnbAttempt = await req(
      'PUT',
      `/organizations/${orgApparelId}/onboarding/draft`,
      { currentStep: 2 },
      prodMgrTok,
    );
    assert.equal(pmOnbAttempt.status, 403); // Production Manager lacks organizations.manage!

    const teamRes = await req('GET', `/organizations/${orgApparelId}/team`, undefined, reloginTok);
    assert.equal(teamRes.status, 200);
    assert.ok(teamRes.json.members.some((m) => m.email === prodMgrEmail && m.roles.includes('Production Manager')));
    assert.ok(teamRes.json.pendingInvitations.some((i) => i.email === `unregistered-${ts}@factory.example` && i.status === 'pending_registration'));

    // 4. Create brand-new non-Apparel org directly from Step 9 (`POST /organizations/onboarding/initialize` for 0-org user)
    const plasticsPayload = {
      idempotencyKey: `init-plastics-${ts}`,
      companyProfile: {
        companyName: `PolyTech Components ${ts}`,
        country: 'India',
        state: 'Maharashtra',
        factoryAddresses: [{ name: 'Pune Plant 1', code: 'PUNE-01', address: 'MIDC Chakan', isPrimary: true }],
      },
      manufacturingProfile: {
        industryKey: 'plastics',
        productsManufactured: 'Industrial ABS Enclosures',
        manufacturingModel: 'make_to_stock',
        monthlyProductionCapacity: 50000,
        capacityUnit: 'units',
      },
      workflowConfig: {
        name: plasticsTpl.workflowName,
        industry: 'plastics',
        stages: plasticsTpl.stages.map((s, idx) => ({ ...s, position: idx + 1 })),
      },
      departmentsWorkforce: {
        departments: plasticsTpl.suggestedDepartments.map((d) => ({
          name: d.name,
          code: d.code,
          unitCode: 'PUNE-01',
          workerCount: d.defaultWorkers,
          dailyCapacityUnits: d.defaultDailyCapacity,
        })),
      },
    };

    const createPlastics = await req('POST', '/organizations/onboarding/initialize', plasticsPayload, foreignTok);
    assert.equal(createPlastics.status, 201);
    const orgPlasticsId = createPlastics.json.organizationId;

    // Retrying createAndInitialize with same idempotencyKey MUST reuse existing org instead of creating a duplicate!
    const retryPlastics = await req('POST', '/organizations/onboarding/initialize', plasticsPayload, foreignTok);
    assert.equal(retryPlastics.status, 201);
    assert.equal(retryPlastics.json.organizationId, orgPlasticsId);
    assert.equal(retryPlastics.json.idempotentReuse, true);

    // 5. Cross-tenant isolation: foreign owner cannot inspect or modify Apex Apparel onboarding/team/dashboard
    assert.equal((await req('GET', `/organizations/${orgApparelId}/onboarding`, undefined, foreignTok)).status, 403);
    assert.equal((await req('PUT', `/organizations/${orgApparelId}/onboarding/draft`, { currentStep: 1 }, foreignTok)).status, 403);
    assert.equal((await req('GET', `/organizations/${orgApparelId}/team`, undefined, foreignTok)).status, 403);
    assert.equal((await req('GET', `/organizations/${orgPlasticsId}/onboarding`, undefined, ownerTok)).status, 403);
  });
});
