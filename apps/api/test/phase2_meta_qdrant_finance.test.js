const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadConfig } = require('../dist/config/env.config');
const { loadOmega } = require('../dist/agent/omega-loader');
const {
  createMetaMuseOmegaProvider,
  classifyProviderError,
} = require('../dist/agent/meta-muse.provider');
const { FinanceService } = require('../dist/finance/finance.service');
const { KnowledgeService } = require('../dist/knowledge/knowledge.service');
const { AuditService } = require('../dist/audit/audit.service');

describe('Phase 2 Stage B/C/D: Meta Muse Omega Provider, Financial Integrity & Qdrant SOP Isolation', () => {
  it('enforces missing API key error, strips unsupported Muse parameters, handles multi-tool calls & error states', async () => {
    const om = await loadOmega();
    const baseCfg = {
      ...loadConfig(),
      modelApiKey: 'test-muse-key-never-logged',
      omegaModel: 'muse-spark-1.3',
      omegaModelBaseUrl: 'https://api.meta.ai/v1',
      omegaModelTimeoutMs: 500,
    };

    // 1. Missing API key must fail explicitly
    assert.throws(
      () => createMetaMuseOmegaProvider(om, { ...baseCfg, modelApiKey: undefined }),
      (err) => err.kind === 'missing_api_key' && err.httpStatus === 503,
    );

    // 2. Strips unsupported Meta parameters (reasoning_effort, stop, logit_bias, logprobs) and parses multi-turn tool calls
    let turn = 0;
    const capturedBodies = [];
    const buildSseResponse = (id, delta, finishReason, usage) => {
      const chunk1 = `data: ${JSON.stringify({ id, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`;
      const chunk2 = `data: ${JSON.stringify({ id, choices: [{ index: 0, delta: {}, finish_reason: finishReason }], usage })}\n\n`;
      const done = `data: [DONE]\n\n`;
      return new Response(`${chunk1}${chunk2}${done}`, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    };
    const mockFetch = async (_url, init) => {
      const parsedBody = JSON.parse(init.body);
      capturedBodies.push(parsedBody);
      turn += 1;

      if (turn === 1) {
        const assistantMsg1 = {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              index: 0,
              id: 'tc_1',
              type: 'function',
              function: { name: 'get_daily_business_summary', arguments: '{}' },
            },
            {
              index: 1,
              id: 'tc_2',
              type: 'function',
              function: { name: 'get_inventory_summary', arguments: '{"materialQuery":"cotton"}' },
            },
          ],
        };
        const usage1 = { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 };
        if (parsedBody.stream) {
          return buildSseResponse('cmpl-1', assistantMsg1, 'tool_calls', usage1);
        }
        return new Response(
          JSON.stringify({
            id: 'cmpl-1',
            choices: [{ index: 0, message: assistantMsg1, finish_reason: 'tool_calls' }],
            usage: usage1,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      const finalJson = JSON.stringify({
        answerSummary: 'Collected revenue today is INR 0 (Asia/Kolkata); Cotton available stock is 420 meters.',
        needsClarification: false,
        clarificationQuestion: null,
        refusedRequest: null,
        orderNumber: null,
        orderId: null,
        diagnosis: {
          summary: 'Grounded reply from Muse via Omega tools.',
          primaryBottleneck: 'None',
          contributingFactors: [],
          verifiedFacts: ['Cotton available=420 meters'],
        },
        missingInformation: [],
        agentRecommendations: [],
        recoveryPlan: {
          rootCause: 'Analytics inquiry',
          affectedStages: [],
          quantityAffected: 0,
          requiredActions: [],
          dependencies: [],
          responsibleDepartment: null,
          expectedImpact: 'Verified summary',
          risks: [],
          informationStillNeeded: [],
          deliveryEstimateStatus: 'calculable',
          revisedEstimatedDeliveryDate: null,
        },
        proposedSensitiveActions: [],
        toolFailuresObserved: [],
      });
      const usage2 = { prompt_tokens: 80, completion_tokens: 60, total_tokens: 140 };
      if (parsedBody.stream) {
        return buildSseResponse('cmpl-2', { role: 'assistant', content: finalJson }, 'stop', usage2);
      }
      return new Response(
        JSON.stringify({
          id: 'cmpl-2',
          choices: [{ index: 0, message: { role: 'assistant', content: finalJson }, finish_reason: 'stop' }],
          usage: usage2,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const provider = createMetaMuseOmegaProvider(om, baseCfg, { fetchImpl: mockFetch, retry: false });
    const summaryTool = om.tool({
      name: 'get_daily_business_summary',
      description: 'Daily metrics',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: () => ({ reportingDateIst: '2026-12-30', collectedRevenueToday: 0 }),
    });
    const invTool = om.tool({
      name: 'get_inventory_summary',
      description: 'Inventory summary',
      inputSchema: { type: 'object', properties: { materialQuery: { type: 'string' } }, additionalProperties: false },
      execute: ({ materialQuery }) => ({ query: materialQuery, available: 420 }),
    });

    const app = om.createOmega({ providers: [provider], tools: [summaryTool, invTool] });
    app.registerAgent(
      om.agent({
        id: 'meta-muse-test',
        name: 'Meta Muse Test',
        instructions: 'Answer using tools.',
        model: provider.id,
        tools: [summaryTool, invTool],
      }),
    );
    const runOut = await app.run('meta-muse-test', 'What is today revenue and cotton stock?');
    assert.equal(turn, 2);
    assert.ok(runOut.toolResults.some((t) => t.name === 'get_daily_business_summary' && t.ok));
    assert.ok(runOut.toolResults.some((t) => t.name === 'get_inventory_summary' && t.ok));
    assert.equal('reasoning_effort' in capturedBodies[0], false);
    assert.equal('stop' in capturedBodies[0], false);
    assert.equal('logit_bias' in capturedBodies[0], false);
    assert.equal('logprobs' in capturedBodies[0], false);

    // 3. HTTP 401 auth failure -> classified without exposing bearer token
    const authFailProvider = createMetaMuseOmegaProvider(om, baseCfg, {
      retry: false,
      fetchImpl: async () => new Response('{"error":"Invalid bearer token"}', { status: 401 }),
    });
    await assert.rejects(
      () =>
        authFailProvider.generate({
          agent: { id: 'a', name: 'a', instructions: 'x', model: authFailProvider.id, modalities: ['text'] },
          messages: [{ role: 'user', content: 'hi' }],
          tools: [],
          modalities: ['text'],
        }),
      (err) => {
        const c = classifyProviderError(err);
        assert.equal(c.kind, 'authentication_failed');
        assert.equal(c.message.includes('test-muse-key-never-logged'), false);
        return true;
      },
    );

    // 4. HTTP 429 rate limit
    const rateProvider = createMetaMuseOmegaProvider(om, baseCfg, {
      retry: false,
      fetchImpl: async () => new Response('Rate limited', { status: 429 }),
    });
    await assert.rejects(
      () =>
        rateProvider.generate({
          agent: { id: 'a', name: 'a', instructions: 'x', model: rateProvider.id, modalities: ['text'] },
          messages: [{ role: 'user', content: 'hi' }],
          tools: [],
          modalities: ['text'],
        }),
      (err) => classifyProviderError(err).kind === 'rate_limited',
    );

    // 5. Invalid malformed model response
    const badJsonProvider = createMetaMuseOmegaProvider(om, baseCfg, {
      retry: false,
      fetchImpl: async () => new Response('{"unexpected":"shape"}', { status: 200 }),
    });
    await assert.rejects(
      () =>
        badJsonProvider.generate({
          agent: { id: 'a', name: 'a', instructions: 'x', model: badJsonProvider.id, modalities: ['text'] },
          messages: [{ role: 'user', content: 'hi' }],
          tools: [],
          modalities: ['text'],
        }),
      (err) => classifyProviderError(err).kind === 'invalid_model_response',
    );

    // 6. Timeout handling
    const slowProvider = createMetaMuseOmegaProvider(om, { ...baseCfg, omegaModelTimeoutMs: 30 }, {
      retry: false,
      fetchImpl: (_u, init) =>
        new Promise((_res, rej) => {
          init?.signal?.addEventListener('abort', () => rej(new Error('Aborted timeout')));
        }),
    });
    await assert.rejects(
      () =>
        slowProvider.generate({
          agent: { id: 'a', name: 'a', instructions: 'x', model: slowProvider.id, modalities: ['text'] },
          messages: [{ role: 'user', content: 'hi' }],
          tools: [],
          modalities: ['text'],
        }),
      (err) => classifyProviderError(err).kind === 'timeout',
    );
  });

  it('enforces Financial Service integrity rules (partial payments, overpayment block, cancelled invoice block, duplicate key idempotency)', async () => {
    const state = {
      invoices: [
        { id: 'inv-1', organization_id: 'org-a', invoice_number: 'INV-101', total_amount: 1000, currency: 'INR', status: 'issued' },
        { id: 'inv-2', organization_id: 'org-a', invoice_number: 'INV-102', total_amount: 500, currency: 'INR', status: 'cancelled' },
      ],
      payments: [],
    };

    const fakeDb = {
      getSchemaCapabilities: () => ({ hasFinancialLedger: true, hasKnowledgeRegistry: true }),
      withTenantTx: async (orgId, fn) => {
        const fakeClient = {
          query: async (sql, params = []) => {
            if (sql.includes('FROM payment_transactions WHERE organization_id = $1 AND idempotency_key = $2')) {
              return { rows: state.payments.filter((p) => p.organization_id === params[0] && p.idempotency_key === params[1]) };
            }
            if (sql.includes('FROM invoices WHERE organization_id = $1 AND id = $2 FOR UPDATE')) {
              return { rows: state.invoices.filter((i) => i.organization_id === params[0] && i.id === params[1]) };
            }
            if (sql.includes("status = 'completed'") && sql.includes('FROM payment_transactions')) {
              const paid = state.payments
                .filter((p) => p.organization_id === params[0] && p.invoice_id === params[1] && p.status === 'completed')
                .reduce((s, x) => s + x.amount, 0);
              return { rows: [{ paid: String(paid) }] };
            }
            if (sql.includes('INSERT INTO payment_transactions')) {
              const dupRef = state.payments.find((p) => p.organization_id === params[0] && p.payment_reference === params[3]);
              if (dupRef) throw Object.assign(new Error('duplicate key'), { code: '23505' });
              const row = {
                id: `pay-${state.payments.length + 1}`,
                organization_id: params[0],
                invoice_id: params[1],
                order_id: params[2],
                payment_reference: params[3],
                amount: params[4],
                currency: params[5],
                payment_method: params[6],
                status: 'completed',
                idempotency_key: params[8],
              };
              state.payments.push(row);
              return { rows: [row] };
            }
            if (sql.includes('UPDATE invoices SET status = $3')) {
              const inv = state.invoices.find((i) => i.organization_id === params[0] && i.id === params[1]);
              inv.status = params[2];
              return { rows: [inv] };
            }
            if (sql.includes('INSERT INTO audit_logs')) {
              return { rows: [] };
            }
            return { rows: [] };
          },
        };
        return fn(fakeClient);
      },
    };

    const audit = new AuditService(fakeDb);
    const finance = new FinanceService(fakeDb, audit);

    // Partial payment 400 / 1000 -> partially_paid
    const p1 = await finance.recordPayment('org-a', 'user-1', {
      invoiceId: 'inv-1',
      paymentReference: 'UTR-001',
      amount: 400,
      idempotencyKey: 'key-1',
    });
    assert.equal(p1.idempotentReuse, false);
    assert.equal(p1.invoice.status, 'partially_paid');

    // Duplicate idempotency key must reuse without adding another payment
    const p1Replay = await finance.recordPayment('org-a', 'user-1', {
      invoiceId: 'inv-1',
      paymentReference: 'UTR-001',
      amount: 400,
      idempotencyKey: 'key-1',
    });
    assert.equal(p1Replay.idempotentReuse, true);
    assert.equal(state.payments.length, 1);

    // Overpayment (>600 remaining) must reject
    await assert.rejects(
      () =>
        finance.recordPayment('org-a', 'user-1', {
          invoiceId: 'inv-1',
          paymentReference: 'UTR-002',
          amount: 700,
        }),
      /exceeds remaining unpaid/i,
    );

    // Payment on cancelled invoice must reject
    await assert.rejects(
      () =>
        finance.recordPayment('org-a', 'user-1', {
          invoiceId: 'inv-2',
          paymentReference: 'UTR-003',
          amount: 100,
        }),
      /cancelled invoice/i,
    );

    // Cross-tenant invoice invisible to org-b
    await assert.rejects(
      () =>
        finance.recordPayment('org-b', 'user-2', {
          invoiceId: 'inv-1',
          paymentReference: 'UTR-004',
          amount: 100,
        }),
      /not found/i,
    );
  });

  it('computes daily summary strictly in Asia/Kolkata calendar day without inferring payments from orders or cancelled invoices', async () => {
    // 2026-12-30 IST spans [2026-12-29T18:30:00Z, 2026-12-30T18:30:00Z)
    const inIstDay = (isoUtc, targetDayIst) => {
      const startUtc = new Date(`${targetDayIst}T00:00:00+05:30`).getTime();
      const endUtc = startUtc + 24 * 60 * 60 * 1000;
      const ts = new Date(isoUtc).getTime();
      return ts >= startUtc && ts < endUtc;
    };

    const orgAData = {
      orders: [
        // 2026-12-29T18:00:00Z == 2026-12-29 23:30 IST (yesterday in IST, NOT today)
        { id: 'o-prev', organization_id: 'org-a', created_at: '2026-12-29T18:00:00Z', total_amount: 9000, status: 'in_production', expected_delivery_date: '2027-01-10' },
        // 2026-12-29T19:00:00Z == 2026-12-30 00:30 IST (TODAY in IST!)
        { id: 'o-today-priced', organization_id: 'org-a', created_at: '2026-12-29T19:00:00Z', total_amount: 5000, status: 'in_production', expected_delivery_date: '2027-01-05' },
        // Unpriced order today -> must increment unpriced_today and flag missing price metric
        { id: 'o-today-unpriced', organization_id: 'org-a', created_at: '2026-12-30T05:00:00Z', total_amount: null, status: 'delayed', expected_delivery_date: '2026-12-28' },
      ],
      invoices: [
        { id: 'i-issued', organization_id: 'org-a', status: 'partially_paid', issued_at: '2026-12-29T20:00:00Z', total_amount: 2000, currency: 'INR' },
        // Unpaid issued invoice (older) -> increases outstanding balance even with zero payments
        { id: 'i-unpaid', organization_id: 'org-a', status: 'issued', issued_at: '2026-12-28T10:00:00Z', total_amount: 1200, currency: 'INR' },
        // Cancelled invoice -> MUST be excluded from active invoiced revenue & outstanding
        { id: 'i-cancelled', organization_id: 'org-a', status: 'cancelled', issued_at: '2026-12-30T04:00:00Z', total_amount: 7777, currency: 'INR' },
      ],
      payments: [
        { id: 'p-today', organization_id: 'org-a', invoice_id: 'i-issued', status: 'completed', received_at: '2026-12-30T06:00:00Z', amount: 800 },
        { id: 'p-yday', organization_id: 'org-a', invoice_id: 'i-issued', status: 'completed', received_at: '2026-12-29T17:00:00Z', amount: 200 },
      ],
    };

    const summaryDb = {
      getSchemaCapabilities: () => ({ hasFinancialLedger: true, hasKnowledgeRegistry: true }),
      withTenantTx: async (orgId, fn) =>
        fn({
          query: async (sql, params = []) => {
            if (sql.includes('::date::text AS d')) {
              return { rows: [{ d: params[0] || '2026-12-30' }] };
            }
            const targetDay = params[0] || '2026-12-30';
            if (sql.includes('FROM orders')) {
              const rows = orgAData.orders.filter((o) => o.organization_id === orgId);
              const todayRows = rows.filter((o) => inIstDay(o.created_at, targetDay));
              const pricedToday = todayRows.filter((o) => o.total_amount !== null);
              return {
                rows: [
                  {
                    created_today: todayRows.length,
                    priced_today: pricedToday.length,
                    unpriced_today: todayRows.filter((o) => o.total_amount === null).length,
                    value_today: pricedToday.length ? pricedToday.reduce((s, o) => s + o.total_amount, 0) : null,
                    delayed_cnt: rows.filter((o) => o.status === 'delayed').length,
                    risk_cnt: 0,
                  },
                ],
              };
            }
            if (sql.includes('FROM quality_checks')) {
              return {
                rows: [{ checks_today: 0, inspected_today: 0, passed_today: 0, rework_today: 0, rejected_today: 0, open_issues: 0 }],
              };
            }
            if (sql.includes('FROM invoices')) {
              const active = orgAData.invoices.filter(
                (i) => i.organization_id === orgId && ['issued', 'partially_paid', 'paid'].includes(i.status),
              );
              const todayInv = active.filter((i) => inIstDay(i.issued_at, targetDay));
              return {
                rows: [
                  {
                    inv_cnt_today: todayInv.length,
                    inv_amt_today: todayInv.reduce((s, i) => s + i.total_amount, 0),
                    total_invoiced: active.reduce((s, i) => s + i.total_amount, 0),
                    currency: 'INR',
                  },
                ],
              };
            }
            if (sql.includes('FROM payment_transactions')) {
              const activeInvIds = new Set(
                orgAData.invoices
                  .filter((i) => i.organization_id === orgId && ['issued', 'partially_paid', 'paid'].includes(i.status))
                  .map((i) => i.id),
              );
              const valid = orgAData.payments.filter(
                (p) => p.organization_id === orgId && p.status === 'completed' && activeInvIds.has(p.invoice_id),
              );
              const todayPay = valid.filter((p) => inIstDay(p.received_at, targetDay));
              return {
                rows: [
                  {
                    pay_cnt_today: todayPay.length,
                    pay_amt_today: todayPay.reduce((s, p) => s + p.amount, 0),
                    total_collected: valid.reduce((s, p) => s + p.amount, 0),
                  },
                ],
              };
            }
            return { rows: [] };
          },
        }),
    };

    const audit = new AuditService(summaryDb);
    const finance = new FinanceService(summaryDb, audit);
    const repA = await finance.getDailyBusinessSummary('org-a', '2026-12-30');
    assert.equal(repA.timezone, 'Asia/Kolkata');
    assert.equal(repA.orders.createdTodayCount, 2); // excludes o-prev (23:30 IST on Dec 29)
    assert.equal(repA.orders.ordersTotalValue, 5000);
    assert.equal(repA.orders.ordersMissingPriceCount, 1);
    assert.equal(repA.financial.invoicedCountToday, 1); // excludes i-cancelled (7777) & yesterday's i-unpaid
    assert.equal(repA.financial.invoicedAmountToday, 2000);
    assert.equal(repA.financial.paymentsReceivedTodayAmount, 800); // excludes p-yday (200)
    assert.equal(repA.financial.totalActiveInvoicedAmount, 3200); // i-issued (2000) + i-unpaid (1200)
    assert.equal(repA.financial.totalCollectedRevenueAllTime, 1000); // 800 + 200
    assert.equal(repA.financial.totalOutstandingBalance, 2200); // 3200 - 1000
    assert.ok(repA.unavailableMetrics.some((m) => m.includes('total_amount is NULL')));

    // Cross-tenant isolation: org-b sees zero orders, invoices, or payments
    const repB = await finance.getDailyBusinessSummary('org-b', '2026-12-30');
    assert.equal(repB.orders.createdTodayCount, 0);
    assert.equal(repB.financial.totalActiveInvoicedAmount, 0);
    assert.equal(repB.financial.totalCollectedRevenueAllTime, 0);
    assert.equal(repB.financial.totalOutstandingBalance, 0);
  });

  it('enforces strict organization_id metadata filters on Qdrant SOP ingestion and retrieval, and remains optional without credentials', async () => {
    const cfg = loadConfig();
    const fakeDb = {
      getSchemaCapabilities: () => ({ hasFinancialLedger: false, hasKnowledgeRegistry: false }),
      tenant: async () => [],
      withTenantTx: async (_org, fn) => fn({ query: async () => ({ rows: [] }) }),
    };
    const audit = { log: async () => {}, logInTx: async () => {} };

    // 1. Optional mode without QDRANT_URL must gracefully report unconfigured
    const unconfSvc = new KnowledgeService({ ...cfg, qdrantUrl: undefined, qdrantApiKey: undefined }, fakeDb, audit);
    const unconfSearch = await unconfSvc.searchSop('org-a', { query: 'stitching' });
    assert.equal(unconfSearch.configured, false);
    assert.deepEqual(unconfSearch.results, []);

    // 2. Configured Qdrant mock client verifies Cloud Inference vector + strict org filter enforcement
    const pointsStore = [];
    const seenQueries = [];
    const mockQdrant = {
      getCollection: async () => ({ status: 'green' }),
      createCollection: async () => {},
      createPayloadIndex: async () => {},
      upsert: async (_col, args) => {
        for (const p of args.points) pointsStore.push(p);
      },
      query: async (_col, args) => {
        seenQueries.push(args);
        const orgMust = args.filter?.must?.find((f) => f.key === 'organization_id');
        const targetOrg = orgMust?.match?.value;
        const filtered = pointsStore
          .filter((p) => p.payload.organization_id === targetOrg)
          .map((p) => ({ id: p.id, score: 0.91, payload: p.payload }));
        return { points: filtered };
      },
    };

    const qSvc = new KnowledgeService(
      { ...cfg, qdrantUrl: 'https://example.qdrant.io', qdrantApiKey: 'test-q-key' },
      fakeDb,
      audit,
    );
    qSvc.setTestClient(mockQdrant);

    const ingA = await qSvc.ingestDocument('org-a', 'u1', {
      docKey: 'SOP-STITCH-02',
      title: 'Stitching Escalation SOP',
      category: 'stitching',
      content: 'Shift overflow to Backup Line B when flatlock capacity drops.',
    });
    assert.equal(ingA.qdrantSynced, true);
    assert.equal(pointsStore[0].vector.model, 'sentence-transformers/all-minilm-l6-v2');

    // Org A sees its SOP
    const resA = await qSvc.searchSop('org-a', { query: 'flatlock backup' });
    assert.equal(resA.results.length, 1);
    assert.equal(resA.results[0].docKey, 'SOP-STITCH-02');

    // Org B cannot retrieve Org A SOP
    const resB = await qSvc.searchSop('org-b', { query: 'flatlock backup' });
    assert.equal(resB.results.length, 0);
    assert.equal(seenQueries[1].filter.must[0].match.value, 'org-b');
  });
});
