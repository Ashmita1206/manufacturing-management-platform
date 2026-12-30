const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { loadConfig } = require('../dist/config/env.config');
const { loadOmega } = require('../dist/agent/omega-loader');
const { TrajectDbAnalysisService } = require('../dist/agent/trajectdb-analysis.service');

describe('Stage K: TrajectDB Agent Trajectory Capture, Failure Analysis, PII Redaction, FP/FN Benchmark & Wire Protocol', () => {
  it('runs 8 labelled failure-analysis scenarios with zero FP/FN, exact failed step localization, PII redaction, and tenant isolation', async () => {
    const cfg = { ...loadConfig(), trajectdbUrl: undefined, trajectdbApiKey: undefined };
    const svc = new TrajectDbAnalysisService(cfg);

    const status = svc.getStatus();
    assert.equal(status.embeddedEngineActive, true);
    assert.equal(status.remoteServerConfigured, false);

    const report = await svc.runLabelledBenchmark('org-stagek-1');
    assert.equal(report.summary.totalScenarios, 8);
    assert.equal(report.summary.truePositives, 6);
    assert.equal(report.summary.trueNegatives, 2);
    assert.equal(report.summary.falsePositives, 0);
    assert.equal(report.summary.falseNegatives, 0);
    assert.equal(report.summary.falsePositiveRate, 0);
    assert.equal(report.summary.falseNegativeRate, 0);
    assert.equal(report.summary.categoryAccuracy, 1);
    assert.equal(report.summary.exactStepLocalizationRate, 1);
    assert.equal(report.summary.allPiiScrubbedCleanly, true);
    assert.equal(report.summary.tenantIsolationVerified, true);
    assert.match(report.remoteVerification.status, /pending_configuration/i);
  });

  it('redacts sensitive manufacturing PII/credentials and connects Omega TraceSink + TrajectDB + counterfactual fork + remote TrajectClient wire calls', async () => {
    const om = await loadOmega();
    const seenRequests = [];

    // Local ephemeral HTTP server implementing future-agi/trajectdb wire protocol endpoints
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        seenRequests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: raw });
        res.writeHead(200, { 'content-type': 'application/json' });
        if (req.url === '/api/v1/query') {
          res.end(JSON.stringify({ columns: ['span_id', 'name', 'status'], rows: [{ span_id: 'sp1', name: 'get_material_shortages', status: 'ERROR' }], row_count: 1 }));
        } else if (req.url === '/api/v1/scores') {
          res.end(JSON.stringify({ upserted: 1 }));
        } else {
          res.end(JSON.stringify({ ok: true }));
        }
      });
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const remoteUrl = `http://127.0.0.1:${port}`;
    const remoteClient = new om.TrajectClient({ baseUrl: remoteUrl, apiKey: 'test-traject-bearer-token' });

    try {
      const cfg = { ...loadConfig(), trajectdbUrl: remoteUrl, trajectdbApiKey: 'test-traject-bearer-token' };
      const svc = new TrajectDbAnalysisService(cfg);

      const sinkHandle = await svc.createSinkForRun({
        orgId: 'org-alpha',
        agentRunId: 'run-pii-1',
        goal: 'Check shortages for buyer.secret@factory.in +91-9876543210 DB=postgres://app_api:SuperSecretPass@localhost:5433/db',
      });

      // Simulate Omega trace events containing raw PII + credentials + failed tool step
      await sinkHandle.sink.record({
        traceId: 'trace-alpha-1',
        runId: 'omega-inner-99',
        timestamp: new Date().toISOString(),
        kind: 'run.started',
        data: { agent: 'production-recovery-agent', input: 'Buyer phone +91-9876543210', apiKey: 'sk-live-secret-99999' },
      });
      await sinkHandle.sink.record({
        traceId: 'trace-alpha-1',
        runId: 'omega-inner-99',
        timestamp: new Date().toISOString(),
        kind: 'tool.finished',
        data: {
          tool: 'get_order_details',
          args: { orderNumber: 'ORD-1042', gstin: '29ABCDE1234F1Z5' },
          output: { order_number: 'ORD-1042', contact: 'owner@plant.in' },
          durationMs: 12,
        },
      });
      await sinkHandle.sink.record({
        traceId: 'trace-alpha-1',
        runId: 'omega-inner-99',
        timestamp: new Date().toISOString(),
        kind: 'tool.failed',
        data: {
          tool: 'get_material_shortages',
          args: { orderNumber: 'ORD-1042' },
          error: 'Simulated DB shortage read timeout (Bearer eyJhbGciOiJIUzI1NiJ9.eyJhIjoxfQ.sigSecret)',
          durationMs: 25,
        },
      });

      const analysis = await svc.analyzeRunByIds('org-alpha', 'run-pii-1', {
        traceId: 'trace-alpha-1',
        omegaRunId: 'omega-inner-99',
        remoteClient,
      });

      assert.equal(analysis.identifiers.trajectoryId, 'trj_run-pii-1');
      assert.equal(analysis.identifiers.traceId, 'trace-alpha-1');
      assert.equal(analysis.failureDetected, true);
      assert.equal(analysis.exactFailedStepIndex, 1); // 0=get_order_details, 1=get_material_shortages
      assert.equal(analysis.failedStepName, 'get_material_shortages');
      assert.equal(analysis.integrity.valid, true);
      assert.ok(analysis.integrity.piiRedactionCount >= 5);
      assert.equal(analysis.engines.remoteServerStatus, 'connected');
      assert.equal(analysis.counterfactualFork?.forkStepIndex, 1);
      assert.equal(analysis.counterfactualFork?.replayedPrefixSteps, 0);

      // Verify zero unredacted secrets/PII appear anywhere in stored output
      const dumped = JSON.stringify(analysis);
      assert.equal(dumped.includes('buyer.secret@factory.in'), false);
      assert.equal(dumped.includes('owner@plant.in'), false);
      assert.equal(dumped.includes('9876543210'), false);
      assert.equal(dumped.includes('29ABCDE1234F1Z5'), false);
      assert.equal(dumped.includes('SuperSecretPass'), false);
      assert.equal(dumped.includes('sigSecret'), false);

      // Cross-tenant query must reject
      await assert.rejects(() => svc.analyzeRunByIds('org-beta', 'run-pii-1'), /not found/i);

      // Verify remote TrajectClient executed documented HTTP endpoints with Bearer auth
      assert.ok(seenRequests.some((r) => r.url === '/api/v1/spans/batch' && r.auth === 'Bearer test-traject-bearer-token'));
      assert.ok(seenRequests.some((r) => r.url === '/api/v1/query'));
      assert.ok(seenRequests.some((r) => r.url === '/api/v1/scores'));
    } finally {
      remoteClient.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
