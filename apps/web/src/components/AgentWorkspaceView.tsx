import React, { useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Bot,
  CheckCircle,
  ClipboardCheck,
  DollarSign,
  Play,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';

interface Props {
  orgId: string;
  initialGoal?: string;
}

const statusBadge = (st: string) => {
  if (st === 'completed' || st === 'executed' || st === 'succeeded' || st === 'approved') return 'badge-success';
  if (st === 'awaiting_approval' || st === 'pending' || st === 'interrupted' || st === 'reused') return 'badge-warn';
  if (st === 'failed' || st === 'rejected') return 'badge-danger';
  return 'badge-info';
};

export const AgentWorkspaceView: React.FC<Props> = ({ orgId, initialGoal }) => {
  const [goal, setGoal] = useState(
    initialGoal || "What is today's collected revenue and which orders are delayed?",
  );
  const [useSimulatedMode, setUseSimulatedMode] = useState(false);
  const [simulateInterruption, setSimulateInterruption] = useState(false);
  const [simulateToolFailure, setSimulateToolFailure] = useState('');
  const [simulateExecCrash, setSimulateExecCrash] = useState(false);

  const [providerStatus, setProviderStatus] = useState<any>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [bundle, setBundle] = useState<any>(null);
  const [traces, setTraces] = useState<any>(null);
  const [evalReport, setEvalReport] = useState<any>(null);
  const [trajectBench, setTrajectBench] = useState<any>(null);
  const [chatHistory, setChatHistory] = useState<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
  const [sopNotice, setSopNotice] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [evalBusy, setEvalBusy] = useState(false);
  const [trajectBusy, setTrajectBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialGoal) setGoal(initialGoal);
  }, [initialGoal]);

  const loadWorkspaceData = async (selectLatest = false) => {
    try {
      const [statusData, runList, traceData] = await Promise.all([
        apiRequest(`/organizations/${orgId}/agent/status`),
        apiRequest<any[]>(`/organizations/${orgId}/agent/runs`),
        apiRequest(`/organizations/${orgId}/agent/traces?limit=40`),
      ]);
      setProviderStatus(statusData);
      if (statusData && !statusData.realProviderConfigured) {
        setUseSimulatedMode(false); // keep production default honest unless user explicitly clicks simulated
      }
      setRuns(runList ?? []);
      setTraces(traceData);
      if (selectLatest && runList?.[0]?.id) {
        const b = await apiRequest(`/organizations/${orgId}/agent/runs/${runList[0].id}`);
        setBundle(b);
        if (Array.isArray(b.run?.conversation_history)) {
          setChatHistory(b.run.conversation_history);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load agent workspace');
    }
  };

  useEffect(() => {
    loadWorkspaceData(true);
  }, [orgId]);

  const selectRun = async (runId: string) => {
    setError(null);
    try {
      const b = await apiRequest(`/organizations/${orgId}/agent/runs/${runId}`);
      setBundle(b);
      setChatHistory(Array.isArray(b.run?.conversation_history) ? b.run.conversation_history : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to inspect run');
    }
  };

  const seedSops = async () => {
    setError(null);
    setSopNotice(null);
    try {
      const res = await apiRequest(`/organizations/${orgId}/knowledge/seed-sops`, { method: 'POST', body: {} });
      setSopNotice(
        `Processed ${res.seededCount} manufacturing SOPs (${res.qdrantSyncedCount} synced to Qdrant vector collection).`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to seed SOPs');
    }
  };

  const startAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest(`/organizations/${orgId}/agent/runs`, {
        method: 'POST',
        body: {
          goal,
          executionMode: useSimulatedMode ? 'simulated_test' : 'production',
          conversationHistory: chatHistory.slice(-6),
          simulateInterruption: simulateInterruption || undefined,
          simulateToolFailure: simulateToolFailure || undefined,
        },
      });
      setBundle(res);
      if (Array.isArray(res.run?.conversation_history)) {
        setChatHistory(res.run.conversation_history);
      }
      await loadWorkspaceData(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Agent run failed');
    } finally {
      setBusy(false);
    }
  };

  const decideApproval = async (approvalId: string, decision: 'approved' | 'rejected') => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest(`/organizations/${orgId}/agent/approvals/${approvalId}/decide`, {
        method: 'POST',
        body: {
          decision,
          note: decision === 'approved' ? 'Approved by Plant Manager in Workspace' : 'Rejected by Plant Manager',
          simulateInterruptionAfterTool: decision === 'approved' && simulateExecCrash ? true : undefined,
        },
      });
      setBundle(res);
      await loadWorkspaceData(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval decision failed');
    } finally {
      setBusy(false);
    }
  };

  const resumeRun = async (runId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiRequest(`/organizations/${orgId}/agent/runs/${runId}/resume`, {
        method: 'POST',
        body: { note: 'Resumed from latest safe Omega/PostgreSQL checkpoint' },
      });
      setBundle(res);
      await loadWorkspaceData(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resume run');
    } finally {
      setBusy(false);
    }
  };

  const runEvals = async (mode: 'simulated_test' | 'live_model') => {
    setEvalBusy(true);
    setError(null);
    try {
      const report = await apiRequest(`/organizations/${orgId}/agent/evals/run`, {
        method: 'POST',
        body: { orderNumber: 'ORD-1042', mode },
      });
      setEvalReport(report);
      await loadWorkspaceData(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Evaluation suite failed');
    } finally {
      setEvalBusy(false);
    }
  };

  const runTrajectBenchmark = async () => {
    setTrajectBusy(true);
    setError(null);
    try {
      const bench = await apiRequest(`/organizations/${orgId}/agent/trajectdb/benchmark`, { method: 'POST', body: {} });
      setTrajectBench(bench);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'TrajectDB failure benchmark failed');
    } finally {
      setTrajectBusy(false);
    }
  };

  const run = bundle?.run;
  const traj = bundle?.trajectoryAnalysis;
  const diag = run?.diagnosis;
  const plan = run?.recovery_plan;
  const structAns = run?.structured_answer;
  const analytics = structAns?.analyticsMetrics;
  const sopCitations: any[] = run?.knowledge_citations ?? structAns?.knowledgeCitations ?? [];
  const missingInfo: string[] = run?.missing_information ?? [];
  const approvals: any[] = bundle?.approvals ?? [];
  const toolExecutions: any[] = bundle?.toolExecutions ?? [];
  const checkpoints: any[] = bundle?.checkpoints ?? [];
  const verify = run?.verification_summary;

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {/* Provider & Qdrant Runtime Banner */}
      <div className="card" style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <span className={`badge ${providerStatus?.realProviderConfigured ? 'badge-success' : 'badge-warn'}`}>
            Model:{' '}
            {providerStatus?.realProviderConfigured
              ? `${providerStatus.activeProvider} (${providerStatus.model})`
              : 'No Live LLM Configured (MODEL_API_KEY unset)'}
          </span>
          <span className={`badge ${providerStatus?.qdrant?.configured ? 'badge-success' : 'badge-neutral'}`}>
            Qdrant SOPs: {providerStatus?.qdrant?.configured ? providerStatus.qdrant.collection : 'Not Configured (Optional)'}
          </span>
          <span className={`badge ${providerStatus?.schemaCapabilities?.hasFinancialLedger ? 'badge-success' : 'badge-warn'}`}>
            Finance Ledger: {providerStatus?.schemaCapabilities?.hasFinancialLedger ? 'Ready (0004)' : 'Pending Migration 0004'}
          </span>
          <span className={`badge ${providerStatus?.trajectDb?.remoteServerConfigured ? 'badge-success' : 'badge-info'}`}>
            TrajectDB: {providerStatus?.trajectDb?.remoteServerConfigured ? 'Embedded + Remote' : 'Embedded Engine (Remote Server Pending)'}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={seedSops}>
            <BookOpen size={14} /> Seed Apparel SOPs
          </button>
          <button type="button" className="btn" onClick={() => runEvals('simulated_test')} disabled={evalBusy}>
            <ClipboardCheck size={14} /> {evalBusy ? 'Evaluating...' : 'Run 10-Case Eval (Simulated Fixture)'}
          </button>
          <button type="button" className="btn" onClick={runTrajectBenchmark} disabled={trajectBusy}>
            <Activity size={14} /> {trajectBusy ? 'Analyzing Trajectories...' : 'Run TrajectDB 8-Case Analysis'}
          </button>
          {providerStatus?.realProviderConfigured && (
            <button type="button" className="btn btn-primary" onClick={() => runEvals('live_model')} disabled={evalBusy}>
              <ClipboardCheck size={14} /> Run Live Model Evals
            </button>
          )}
        </div>
      </div>

      {sopNotice && <div className="alert alert-info" style={{ marginBottom: 0 }}>{sopNotice}</div>}
      {error && <div className="alert alert-error" style={{ marginBottom: 0 }}>{error}</div>}

      {/* Conversational Analytics & Agent Prompt */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 18, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Bot size={20} color="#1d4ed8" /> Conversational Operations Analyst & Recovery Agent
            </h2>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
              Meta Muse + Future AGI Omega Durable Runs + Strict PostgreSQL Financial Ledger + Qdrant SOP Citations.
            </div>
          </div>
          {chatHistory.length > 0 && (
            <button type="button" className="btn" onClick={() => setChatHistory([])}>
              Clear Conversation
            </button>
          )}
        </div>

        {/* Conversation Thread */}
        {chatHistory.length > 0 && (
          <div style={{ display: 'grid', gap: 8, maxHeight: 220, overflowY: 'auto', marginBottom: 12, padding: 10, background: 'var(--surface-alt)', borderRadius: 8, border: '1px solid var(--border)' }}>
            {chatHistory.map((m, idx) => (
              <div
                key={idx}
                style={{
                  alignSelf: m.role === 'user' ? 'end' : 'start',
                  background: m.role === 'user' ? '#eff6ff' : '#ffffff',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: '8px 12px',
                  fontSize: 13,
                }}
              >
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 2 }}>
                  {m.role === 'user' ? 'Operations Manager' : 'LoomPulse AI Agent'}
                </div>
                <div>{m.content}</div>
              </div>
            ))}
          </div>
        )}

        <form onSubmit={startAgent} style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {[
              { label: "Today's Collected Revenue?", text: "What is today's collected revenue and outstanding balance?" },
              { label: "Today's Sales & Orders", text: "What were today's sales?" },
              { label: 'Delayed Orders', text: 'Which orders are delayed or at risk of missing their delivery date?' },
              { label: 'Cotton Stock', text: 'What is our current cotton stock?' },
              { label: 'Delay-Causing Stage', text: 'Which production stage is causing the most delays?' },
              { label: 'QC Passed Today', text: 'How many units passed quality inspection today?' },
              { label: 'Recover ORD-1042', text: 'Why is Order ORD-1042 delayed and what should we do to recover it?' },
              { label: 'Stitching SOP', text: 'Search SOP guidelines for stitching bottleneck recovery and flatlock escalation.' },
            ].map((p) => (
              <button key={p.label} type="button" className="btn" style={{ fontSize: 12, padding: '5px 10px' }} onClick={() => setGoal(p.text)}>
                {p.label}
              </button>
            ))}
          </div>

          <textarea
            className="textarea"
            rows={2}
            required
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="Ask about daily revenue, outstanding invoices, cotton stock, SOPs, or delayed orders..."
          />

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 12, color: 'var(--muted)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, color: useSimulatedMode ? 'var(--warn)' : 'inherit', fontWeight: useSimulatedMode ? 700 : 400 }}>
                <input type="checkbox" checked={useSimulatedMode} onChange={(e) => setUseSimulatedMode(e.target.checked)} />
                Explicit Simulated Mode (Not a real LLM)
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="checkbox" checked={simulateInterruption} onChange={(e) => setSimulateInterruption(e.target.checked)} />
                Simulate checkpoint interrupt
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="checkbox" checked={simulateExecCrash} onChange={(e) => setSimulateExecCrash(e.target.checked)} />
                Simulate post-tool crash
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                Fail tool:
                <select className="select" style={{ width: 165, padding: '3px 6px', fontSize: 12 }} value={simulateToolFailure} onChange={(e) => setSimulateToolFailure(e.target.value)}>
                  <option value="">None (Normal DB)</option>
                  <option value="get_material_shortages">get_material_shortages</option>
                  <option value="get_production_status">get_production_status</option>
                </select>
              </label>
            </div>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <Play size={14} /> {busy ? 'Running Agent...' : useSimulatedMode ? 'Run Simulated Agent' : 'Ask Live Agent'}
            </button>
          </div>
        </form>
      </div>

      {/* Eval Report Banner */}
      {evalReport && (
        <div className="card" style={{ borderColor: evalReport.passed ? '#86efac' : '#fecaca' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 16 }}>
                Omega EvalRunner + TraceAI ({evalReport.isLiveModelEvaluation ? 'LIVE MODEL' : 'SIMULATED FIXTURE'}): {evalReport.passedCount}/{evalReport.totalScenarios} Passed
              </h3>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>{evalReport.simulatedFixtureNote}</div>
            </div>
            <span className={`badge ${evalReport.passed ? 'badge-success' : 'badge-danger'}`}>
              {evalReport.passed ? 'ALL SCENARIOS PASSED' : 'FAILURES DETECTED'}
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Scenario</th>
                  <th>Status</th>
                  <th>Score</th>
                  <th>Evidence / Judge Details</th>
                </tr>
              </thead>
              <tbody>
                {(evalReport.scenarios ?? []).map((s: any) => (
                  <tr key={s.id}>
                    <td style={{ fontWeight: 600 }}>{s.title}</td>
                    <td><span className={`badge ${s.passed ? 'badge-success' : 'badge-danger'}`}>{s.passed ? 'PASS' : 'FAIL'}</span></td>
                    <td>{s.score}</td>
                    <td className="mono">{s.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Active Run Structured Evidence & Recovery Inspector */}
      {run && (
        <div style={{ display: 'grid', gap: 16 }}>
          <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className={`badge ${statusBadge(run.status)}`}>{run.status.replace(/_/g, ' ')}</span>
                <span className={`badge ${run.execution_mode === 'simulated_test' || diag?.simulated ? 'badge-warn' : 'badge-info'}`}>
                  {run.provider_mode}
                </span>
                {run.order_number && <span className="badge badge-info">Order: {run.order_number}</span>}
                <span className="mono" style={{ color: 'var(--muted)' }}>Run {run.id.slice(0, 8)} · Step: {run.current_step}</span>
              </div>
              <div style={{ marginTop: 6, fontWeight: 600 }}>{structAns?.answerSummary || diag?.summary || run.goal}</div>
              {run.error_message && <div className="alert alert-warn" style={{ marginTop: 8, marginBottom: 0 }}>{run.error_message}</div>}
            </div>

            {run.status === 'interrupted' && (
              <button className="btn btn-primary" onClick={() => resumeRun(run.id)} disabled={busy}>
                <RotateCcw size={15} /> Resume from Last Checkpoint
              </button>
            )}
          </div>

          {/* Financial & Operational Analytics KPI Strip (when analyticsMetrics returned) */}
          {analytics?.financial && (
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <h3 style={{ margin: 0, fontSize: 15, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <DollarSign size={16} color="#15803d" /> Live Financial & Daily Analytics ({analytics.reportingDateIst}, {analytics.timezone})
                </h3>
                <span className="badge badge-neutral">Source: {analytics.source}</span>
              </div>
              <div className="grid-kpi" style={{ marginBottom: 0 }}>
                <div>
                  <div className="kpi-label">Orders Created Today</div>
                  <div className="kpi-val" style={{ fontSize: 22 }}>{analytics.orders?.createdTodayCount ?? 0}</div>
                </div>
                <div>
                  <div className="kpi-label">Total Order Value (Priced)</div>
                  <div className="kpi-val" style={{ fontSize: 22 }}>
                    {analytics.orders?.ordersTotalValue !== null && analytics.orders?.ordersTotalValue !== undefined
                      ? `${analytics.financial.currency} ${analytics.orders.ordersTotalValue}`
                      : 'Unavailable / Unpriced'}
                  </div>
                </div>
                <div>
                  <div className="kpi-label">Active Invoiced Amount</div>
                  <div className="kpi-val" style={{ fontSize: 22 }}>
                    {analytics.financial.totalActiveInvoicedAmount !== null
                      ? `${analytics.financial.currency} ${analytics.financial.totalActiveInvoicedAmount}`
                      : 'Unavailable'}
                  </div>
                </div>
                <div>
                  <div className="kpi-label">Payments Received Today</div>
                  <div className="kpi-val" style={{ fontSize: 22, color: 'var(--success)' }}>
                    {analytics.financial.paymentsReceivedTodayAmount !== null
                      ? `${analytics.financial.currency} ${analytics.financial.paymentsReceivedTodayAmount}`
                      : 'Unavailable'}
                  </div>
                </div>
                <div>
                  <div className="kpi-label">Outstanding Balance</div>
                  <div className="kpi-val" style={{ fontSize: 22, color: 'var(--warn)' }}>
                    {analytics.financial.totalOutstandingBalance !== null
                      ? `${analytics.financial.currency} ${analytics.financial.totalOutstandingBalance}`
                      : 'Unavailable'}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Qdrant SOP Citations Panel */}
          {sopCitations.length > 0 && (
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <h3 style={{ margin: 0, fontSize: 15, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <BookOpen size={16} color="#1d4ed8" /> Retrieved Manufacturing SOP Citations ({sopCitations.length})
                </h3>
                <span className="badge badge-neutral">SOP Reference Only — Never Live Stock/Payment Proof</span>
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                {sopCitations.map((c, idx) => (
                  <div key={idx} style={{ padding: 10, background: 'var(--surface-alt)', borderRadius: 8, border: '1px solid var(--border)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700 }}>
                      <span>{c.docKey} v{c.version} — {c.title}</span>
                      <span className="badge badge-info">Score: {Math.round(Number(c.score ?? 0) * 100)}%</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>{c.excerpt}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid-2">
            {/* Column 1: Verified Facts vs Inferred Diagnosis vs Missing Info */}
            <div className="card" style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>Verified Facts vs Inferred Plan vs Missing Info</h3>

              {diag?.refusedRequest?.refused && (
                <div className="alert alert-error" style={{ marginBottom: 0 }}>
                  <strong>Request Refused by Guardrail:</strong> {diag.refusedRequest.reason}
                </div>
              )}

              {diag?.clarificationQuestion && (
                <div className="alert alert-warn" style={{ marginBottom: 0 }}>
                  <strong>Clarification Needed:</strong> {diag.clarificationQuestion}
                </div>
              )}

              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--success)', textTransform: 'uppercase', marginBottom: 4 }}>
                  Verified Facts Retrieved from PostgreSQL
                </div>
                {(diag?.verifiedFacts ?? []).length === 0 ? (
                  <div style={{ fontSize: 13, color: 'var(--muted)' }}>No verified facts committed yet.</div>
                ) : (
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                    {diag.verifiedFacts.map((f: string, idx: number) => <li key={idx}>{f}</li>)}
                  </ul>
                )}
              </div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--warn)', textTransform: 'uppercase', marginBottom: 4 }}>
                  Missing / Unavailable Data (Never Fabricated)
                </div>
                {missingInfo.length === 0 ? (
                  <div style={{ fontSize: 13, color: 'var(--muted)' }}>All required operational fields retrieved cleanly.</div>
                ) : (
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--warn)' }}>
                    {missingInfo.map((m: string, idx: number) => <li key={idx}>{m}</li>)}
                  </ul>
                )}
              </div>

              {plan && (
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--info)', textTransform: 'uppercase', marginBottom: 4 }}>
                    Agent Diagnosis & Recovery Plan
                  </div>
                  <div style={{ fontSize: 13, marginBottom: 6 }}><strong>Root Cause:</strong> {plan.rootCause}</div>
                  {plan.quantityAffected > 0 && (
                    <div style={{ fontSize: 13, marginBottom: 6 }}>
                      <strong>Quantity Affected:</strong> {plan.quantityAffected} pcs · <strong>Department:</strong> {plan.responsibleDepartment ?? 'Multiple'}
                    </div>
                  )}
                  <div style={{ fontSize: 13, marginBottom: 6 }}>
                    <strong>Delivery Estimate:</strong>{' '}
                    {plan.deliveryEstimateStatus === 'calculable'
                      ? plan.revisedEstimatedDeliveryDate ?? 'On track / N/A'
                      : 'Cannot reliably calculate without confirmed missing data'}
                  </div>
                  <ul style={{ margin: '4px 0', paddingLeft: 18, fontSize: 13 }}>
                    {(plan.requiredActions ?? []).map((a: string, i: number) => <li key={i}>{a}</li>)}
                  </ul>
                </div>
              )}
            </div>

            {/* Column 2: Approval Requests, Checkpoints & Verification */}
            <div className="card" style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
              <h3 style={{ margin: 0, fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                <ShieldAlert size={18} color="#b45309" /> Approval-Gated Sensitive Actions ({approvals.length})
              </h3>
              {approvals.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                  No pending sensitive write actions for this run state.
                </div>
              ) : (
                <div style={{ display: 'grid', gap: 10 }}>
                  {approvals.map((app) => (
                    <div key={app.id} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12, background: 'var(--surface-alt)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <span className="mono" style={{ fontWeight: 700 }}>{app.tool_name}</span>
                        <span className={`badge ${statusBadge(app.status)}`}>{app.status}</span>
                      </div>
                      <div style={{ fontSize: 13, fontWeight: 600, marginTop: 4 }}>{app.action_summary}</div>
                      <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>{app.consequences}</div>
                      <div className="mono" style={{ marginTop: 6, color: 'var(--muted)', fontSize: 11 }}>
                        Idempotency key: {app.idempotency_key}
                      </div>
                      {app.status === 'pending' && (
                        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                          <button className="btn btn-success" onClick={() => decideApproval(app.id, 'approved')} disabled={busy}>
                            <CheckCircle size={14} /> Approve & Execute
                          </button>
                          <button className="btn btn-danger" onClick={() => decideApproval(app.id, 'rejected')} disabled={busy}>
                            <XCircle size={14} /> Reject
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {verify && (
                <div style={{ border: '1px solid #86efac', background: '#f0fdf4', borderRadius: 8, padding: 12 }}>
                  <div style={{ fontWeight: 700, color: 'var(--success)', fontSize: 13, marginBottom: 4 }}>
                    Post-Execution PostgreSQL Verification Passed
                  </div>
                  <div style={{ fontSize: 12 }}>
                    Verified At: {new Date(verify.verifiedAt).toLocaleString()} · Order Status: <strong>{verify.orderStatus ?? 'N/A'}</strong> · Assignments: <strong>{verify.assignmentsCount ?? 0}</strong>
                  </div>
                </div>
              )}

              <div>
                <h4 style={{ margin: '0 0 6px', fontSize: 14 }}>Durable Checkpoints ({checkpoints.length})</h4>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {checkpoints.map((c) => (
                    <span key={c.id} className={`badge ${statusBadge(c.status)}`}>
                      #{c.step_number} {c.step_name} ({c.status})
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="card">
            <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Authenticated Tool Executions ({toolExecutions.length})</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Tool</th>
                    <th>Status</th>
                    <th>Duration</th>
                    <th>Idempotency Key</th>
                    <th>Outcome / Error</th>
                  </tr>
                </thead>
                <tbody>
                  {toolExecutions.map((te) => (
                    <tr key={te.id}>
                      <td className="mono">{te.tool_name}</td>
                      <td><span className={`badge ${statusBadge(te.status)}`}>{te.status}</span></td>
                      <td>{te.duration_ms ?? 0} ms</td>
                      <td className="mono">{te.idempotency_key ?? '—'}</td>
                      <td style={{ fontSize: 12, color: te.error_message ? 'var(--danger)' : 'var(--muted)' }}>
                        {te.error_message || (te.output_payload?.idempotentReuse ? 'Reused prior executed result (zero duplicate write)' : 'Completed & logged')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* History + TraceAI */}
      <div className="grid-2">
        <div className="card">
          <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Recent Agent Runs ({runs.length})</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Goal</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id} style={{ background: run?.id === r.id ? '#eff6ff' : undefined }}>
                    <td className="mono">{r.order_number ?? '—'}</td>
                    <td style={{ maxWidth: 260 }}>{r.goal}</td>
                    <td><span className={`badge ${statusBadge(r.status)}`}>{r.status}</span></td>
                    <td>
                      <button className="btn" style={{ padding: '4px 8px', fontSize: 12 }} onClick={() => selectRun(r.id)}>
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <h3 style={{ margin: 0, fontSize: 15, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Activity size={16} /> Future AGI TraceAI (`@traceai/fi-core`) Spans
            </h3>
            <span className="badge badge-info">{traces?.spans?.length ?? 0} spans</span>
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>
            {traces?.status?.note ?? 'Initializing tracer...'}
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Span</th>
                  <th>Duration</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {(traces?.spans ?? []).slice(0, 10).map((sp: any) => (
                  <tr key={sp.spanId}>
                    <td className="mono">{sp.name}</td>
                    <td>{sp.durationMs} ms</td>
                    <td>
                      <span className={`badge ${sp.statusCode === 2 ? 'badge-danger' : 'badge-success'}`}>
                        {sp.statusCode === 2 ? 'ERROR' : 'OK'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* TrajectDB Failure Analysis Diagnostic Report */}
      {traj && (
        <div className="card" style={{ borderColor: traj.failureDetected ? '#fecaca' : '#bfdbfe' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>TrajectDB Trajectory & Failure Analysis ({traj.engines?.schemaVersion})</h3>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <span className={`badge ${traj.failureDetected ? 'badge-danger' : traj.recoveredFromInterruption ? 'badge-warn' : 'badge-success'}`}>
                Verdict: {traj.verdict}
              </span>
              <span className="badge badge-neutral">
                Remote Server: {traj.engines?.remoteServerStatus ?? 'pending_configuration'}
              </span>
              <span className="badge badge-info">
                Integrity: {traj.integrity?.valid ? 'Valid' : 'Tampered'} · Redacted PII: {traj.integrity?.piiRedactionCount ?? 0}
              </span>
            </div>
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }} className="mono">
            Trajectory: {traj.identifiers?.trajectoryId} · Omega Run: {traj.identifiers?.omegaRunId ?? '—'} · Trace: {traj.identifiers?.traceId ?? '—'}
          </div>
          <div style={{ fontSize: 13, marginBottom: 8 }}>
            <strong>Primary Category:</strong> <span className="mono">{traj.primaryCategory}</span>
            {traj.exactFailedStepIndex !== null && traj.exactFailedStepIndex !== undefined && (
              <span> · <strong>Exact Failed Step:</strong> #{traj.exactFailedStepIndex} (<span className="mono">{traj.failedStepName}</span>)</span>
            )}
          </div>
          <div style={{ fontSize: 13, marginBottom: 10 }}>
            <strong>Likely Cause:</strong> {traj.likelyCause}
          </div>
          {traj.counterfactualFork && (
            <div className="alert alert-info" style={{ fontSize: 12, marginBottom: 10 }}>
              Counterfactual Fork at Step #{traj.counterfactualFork.forkStepIndex} ({traj.counterfactualFork.interventionLabel}): replayedPrefixSteps={traj.counterfactualFork.replayedPrefixSteps}, skippedPrefixSteps={traj.counterfactualFork.skippedPrefixSteps}, causalLift={traj.counterfactualFork.causalLift}
            </div>
          )}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Step #</th>
                  <th>Kind</th>
                  <th>Action</th>
                  <th>Status</th>
                  <th>Reward</th>
                  <th>Error / Info</th>
                </tr>
              </thead>
              <tbody>
                {(traj.steps ?? []).map((st: any) => (
                  <tr key={st.stepIndex}>
                    <td className="mono">#{st.stepIndex}</td>
                    <td>{st.kind}</td>
                    <td className="mono">{st.name}</td>
                    <td><span className={`badge ${st.ok ? 'badge-success' : 'badge-danger'}`}>{st.ok ? 'OK' : 'FAIL'}</span></td>
                    <td>{st.reward}</td>
                    <td style={{ fontSize: 12 }}>{st.error ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {trajectBench && (
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 15 }}>
                TrajectDB 8-Scenario Failure Benchmark (TP={trajectBench.summary?.truePositives}, TN={trajectBench.summary?.trueNegatives}, FP={trajectBench.summary?.falsePositives}, FN={trajectBench.summary?.falseNegatives})
              </h3>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                Step Localization Rate: {Math.round((trajectBench.summary?.exactStepLocalizationRate ?? 0) * 100)}% · PII Redaction Clean: {String(trajectBench.summary?.allPiiScrubbedCleanly)} · Remote Client: {trajectBench.remoteVerification?.status}
              </div>
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Scenario</th>
                  <th>Expected</th>
                  <th>Predicted</th>
                  <th>Step #</th>
                  <th>Matrix</th>
                </tr>
              </thead>
              <tbody>
                {(trajectBench.scenarios ?? []).map((sc: any) => (
                  <tr key={sc.scenarioId}>
                    <td style={{ fontWeight: 600 }}>{sc.title}</td>
                    <td className="mono">{sc.expectedCategory}</td>
                    <td className="mono">{sc.predictedCategory}</td>
                    <td className="mono">{sc.predictedFailedStepIndex ?? '—'} / {sc.expectedFailedStepIndex ?? '—'}</td>
                    <td><span className={`badge ${sc.classificationOutcome === 'TP' || sc.classificationOutcome === 'TN' ? 'badge-success' : 'badge-danger'}`}>{sc.classificationOutcome}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
