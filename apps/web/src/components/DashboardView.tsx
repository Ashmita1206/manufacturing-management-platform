import React from 'react';
import {
  AlertTriangle,
  Bot,
  Boxes,
  CheckCircle2,
  ClipboardList,
  Layers,
  Settings,
  Sparkles,
} from 'lucide-react';

interface Props {
  data: any;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onSeedDemo: () => void;
  seeding: boolean;
  onNavigateAgent: (prompt?: string) => void;
  onNavigateTab?: (tab: 'orders' | 'production' | 'inventory' | 'agent') => void;
  onOpenSetup?: () => void;
}

export const DashboardView: React.FC<Props> = ({
  data,
  loading,
  error,
  onRefresh,
  onSeedDemo,
  seeding,
  onNavigateAgent,
  onNavigateTab,
  onOpenSetup,
}) => {
  if (loading && !data) return <div className="card">Loading live plant metrics...</div>;
  if (error) {
    return (
      <div className="alert alert-error">
        {error} <button className="btn" onClick={onRefresh}>Retry</button>
      </div>
    );
  }

  const orders = data?.orders ?? {};
  const prod = data?.production ?? {};
  const inv = data?.inventory ?? {};
  const qc = data?.quality ?? {};
  const recent = data?.recentActivity ?? [];
  const lowStock: any[] = data?.lowStockMaterials ?? [];
  const deptStatus: any[] = data?.departmentStatus ?? [];
  const pendingApprovals: any[] = data?.pendingApprovals ?? [];
  const agentInsights: any[] = data?.agentInsights ?? [];
  const orgProf = data?.organizationProfile;
  const company = orgProf?.companyProfile;
  const mfg = orgProf?.manufacturingProfile;
  const biz = orgProf?.businessConfig;

  const totalOrders = Number(orders.total_orders ?? 0);
  const completionPct =
    Number(prod.total_planned_units ?? 0) > 0
      ? Math.round((Number(prod.total_completed_units ?? 0) / Number(prod.total_planned_units ?? 1)) * 100)
      : 0;

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {company && (
        <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 16 }}>{company.companyName || orgProf?.legalName}</strong>
              {company.industry && <span className="badge badge-info">{company.industry}</span>}
              {mfg?.manufacturingModel && (
                <span className="badge badge-neutral">{String(mfg.manufacturingModel).replace(/_/g, ' ')}</span>
              )}
              {biz?.defaultCurrency && <span className="badge badge-neutral">Currency: {biz.defaultCurrency}</span>}
            </div>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
              {[company.state, company.country].filter(Boolean).join(', ')}
              {mfg?.productsManufactured ? ` · Products: ${mfg.productsManufactured}` : ''}
              {mfg?.monthlyProductionCapacity ? ` · Capacity: ${mfg.monthlyProductionCapacity} ${mfg.capacityUnit || 'units'}/mo` : ''}
            </div>
          </div>
          {onOpenSetup && (
            <button type="button" className="btn" onClick={onOpenSetup}>
              <Settings size={14} /> Edit Company Setup
            </button>
          )}
        </div>
      )}

      {totalOrders === 0 && (
        <div className="card" style={{ borderColor: '#93c5fd', background: '#eff6ff', display: 'grid', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <div>
              <strong>Your workspace is initialized — create your first live order, inventory receipt, or batch.</strong>
              <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>
                Metrics below reflect your actual PostgreSQL database (no fake operational data). Use the quick links or optionally load our synthetic apparel demo dataset.
              </div>
            </div>
            <button className="btn" onClick={onSeedDemo} disabled={seeding}>
              {seeding ? 'Seeding Demo Data...' : 'Load Synthetic Demo Data'}
            </button>
          </div>
          {onNavigateTab && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-primary" onClick={() => onNavigateTab('orders')}>
                <ClipboardList size={14} /> Create First Order
              </button>
              <button type="button" className="btn" onClick={() => onNavigateTab('inventory')}>
                <Boxes size={14} /> Add Raw Material Stock
              </button>
              <button type="button" className="btn" onClick={() => onNavigateTab('production')}>
                <Layers size={14} /> Configure Production
              </button>
            </div>
          )}
        </div>
      )}

      <div className="grid-kpi">
        <div className="card">
          <div className="kpi-label">Active Orders</div>
          <div className="kpi-val">{orders.active_orders ?? 0}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>
            {orders.in_production_orders ?? 0} in production · {orders.completed_orders ?? 0} completed
          </div>
        </div>
        <div className="card">
          <div className="kpi-label">Delayed Orders</div>
          <div className="kpi-val" style={{ color: Number(orders.delayed_orders) > 0 ? 'var(--danger)' : 'var(--success)' }}>
            {orders.delayed_orders ?? 0}
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>{orders.orders_at_risk ?? 0} additional at risk</div>
        </div>
        <div className="card">
          <div className="kpi-label">Material Shortages</div>
          <div className="kpi-val" style={{ color: Number(inv.open_shortages) > 0 || lowStock.length > 0 ? 'var(--warn)' : 'var(--success)' }}>
            {inv.open_shortages ?? 0}
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>
            {inv.total_shortage_qty ?? 0} deficit · {lowStock.length} low-stock alert(s)
          </div>
        </div>
        <div className="card">
          <div className="kpi-label">Quality Issues</div>
          <div className="kpi-val" style={{ color: Number(qc.open_quality_issues) > 0 ? 'var(--danger)' : 'var(--success)' }}>
            {qc.open_quality_issues ?? 0}
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>
            {qc.total_rework_units ?? 0} rework / {qc.total_rejected_units ?? 0} rejected
          </div>
        </div>
        <div className="card">
          <div className="kpi-label">Pending Approvals</div>
          <div className="kpi-val" style={{ color: pendingApprovals.length > 0 ? 'var(--warn)' : 'var(--text)' }}>
            {pendingApprovals.length}
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Human-in-the-loop agent actions</div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <h3 style={{ margin: 0, fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Layers size={18} /> Floor Production Progress
            </h3>
            <span className="badge badge-info">{completionPct}% Output Logged</span>
          </div>
          <div className="progress-track" style={{ marginBottom: 12 }}>
            <div className="progress-fill" style={{ width: `${Math.min(100, completionPct)}%` }} />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, fontSize: 13 }}>
            <div><strong>{prod.completed_stages ?? 0}</strong> Completed stages</div>
            <div><strong>{prod.active_stages ?? 0}</strong> Active stages</div>
            <div style={{ color: 'var(--danger)' }}>
              <strong>{prod.delayed_stages ?? 0}</strong> Delayed / <strong>{prod.rework_stages ?? 0}</strong> Rework
            </div>
          </div>

          {Number(orders.delayed_orders) > 0 && (
            <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, color: 'var(--muted)' }}>
                Launch the Omega AI Production Recovery Agent to diagnose delays and propose safe actions.
              </span>
              <button
                className="btn btn-primary"
                onClick={() => onNavigateAgent('Order ORD-1042 is delayed. Investigate the issue and help us recover the delivery schedule.')}
              >
                <Sparkles size={15} /> Recover ORD-1042
              </button>
            </div>
          )}
        </div>

        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <h3 style={{ margin: 0, fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Bot size={18} /> AI Recovery Agent Insights &amp; Approvals
            </h3>
            <button type="button" className="btn" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => onNavigateAgent()}>
              Open Agent
            </button>
          </div>
          {pendingApprovals.length > 0 && (
            <div className="alert alert-warn" style={{ marginBottom: 10 }}>
              <AlertTriangle size={14} style={{ verticalAlign: 'middle', marginRight: 6 }} />
              {pendingApprovals.length} action(s) awaiting manager approval: <strong>{pendingApprovals[0].action_summary}</strong>
            </div>
          )}
          {agentInsights.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>
              No AI investigation runs recorded yet. Open AI Agent Workspace whenever a delay or shortage needs analysis.
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              {agentInsights.slice(0, 3).map((ins: any) => (
                <div key={ins.id} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, fontSize: 13 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span className="badge badge-info">{ins.status}</span>
                    {ins.order_number && <span className="mono">{ins.order_number}</span>}
                  </div>
                  <div style={{ fontWeight: 600, marginTop: 4 }}>{ins.diagnosis?.answerSummary || ins.diagnosis?.summary || ins.goal}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Department-Wise Production Status + Low-Stock Material Alerts */}
      <div className="grid-2">
        <div className="card">
          <h3 style={{ margin: '0 0 10px', fontSize: 16 }}>Department-Wise Production Status</h3>
          {deptStatus.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>No departments configured yet.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Department</th>
                    <th>Capacity/Day</th>
                    <th>Active</th>
                    <th>Delayed</th>
                    <th>Units Done / Planned</th>
                  </tr>
                </thead>
                <tbody>
                  {deptStatus.map((d: any) => (
                    <tr key={d.id}>
                      <td>
                        <strong>{d.name}</strong>
                        <div className="mono" style={{ color: 'var(--muted)' }}>{d.code}</div>
                      </td>
                      <td>{d.daily_capacity_units}</td>
                      <td>{d.active_stages}</td>
                      <td style={{ color: d.delayed_stages > 0 ? 'var(--danger)' : undefined, fontWeight: d.delayed_stages > 0 ? 700 : 400 }}>
                        {d.delayed_stages}
                      </td>
                      <td className="mono">{d.completed_units} / {d.planned_units}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <h3 style={{ margin: '0 0 10px', fontSize: 16 }}>Low-Stock Material Alerts</h3>
          {lowStock.length === 0 ? (
            <div style={{ color: 'var(--success)', fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
              <CheckCircle2 size={15} /> All configured materials are above minimum reorder thresholds (or none added yet).
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Material</th>
                    <th>Available</th>
                    <th>Min Threshold</th>
                  </tr>
                </thead>
                <tbody>
                  {lowStock.map((m: any) => (
                    <tr key={m.id}>
                      <td>
                        <strong>{m.name}</strong>
                        <div className="mono" style={{ color: 'var(--muted)' }}>{m.sku} · {m.category}</div>
                      </td>
                      <td style={{ color: 'var(--danger)', fontWeight: 700 }}>
                        {m.available_quantity} {m.unit_of_measurement}
                      </td>
                      <td>{m.reorder_level} {m.unit_of_measurement}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Recent Operations */}
      <div className="card">
        <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Recent Operations &amp; Agent Activity</h3>
        {recent.length === 0 ? (
          <div style={{ color: 'var(--muted)', fontSize: 13 }}>No recent activity logged yet.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Status</th>
                  <th>Time</th>
                </tr>
              </thead>
              <tbody>
                {recent.slice(0, 8).map((ev: any) => (
                  <tr key={ev.id}>
                    <td><span className="badge badge-neutral">{ev.actor_type}</span></td>
                    <td className="mono">{ev.action}</td>
                    <td>
                      <span className={`badge ${ev.status === 'success' ? 'badge-success' : ev.status === 'pending_approval' ? 'badge-warn' : 'badge-danger'}`}>
                        {ev.status}
                      </span>
                    </td>
                    <td style={{ color: 'var(--muted)', fontSize: 12 }}>
                      {new Date(ev.created_at).toLocaleTimeString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
