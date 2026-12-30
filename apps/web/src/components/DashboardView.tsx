import React from 'react';
import { AlertTriangle, CheckCircle2, PackageX, Layers, Sparkles } from 'lucide-react';

interface Props {
  data: any;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onSeedDemo: () => void;
  seeding: boolean;
  onNavigateAgent: (prompt?: string) => void;
}

export const DashboardView: React.FC<Props> = ({
  data,
  loading,
  error,
  onRefresh,
  onSeedDemo,
  seeding,
  onNavigateAgent,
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
  const totalOrders = Number(orders.total_orders ?? 0);
  const completionPct =
    Number(prod.total_planned_units ?? 0) > 0
      ? Math.round((Number(prod.total_completed_units ?? 0) / Number(prod.total_planned_units ?? 1)) * 100)
      : 0;

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {totalOrders === 0 && (
        <div className="card" style={{ borderColor: '#93c5fd', background: '#eff6ff', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <strong>No orders in this organization yet.</strong>
            <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>
              Load the synthetic apparel factory dataset (9-stage workflow, 9 departments, delayed order ORD-1042, material shortage ORD-1043, QC rework ORD-1044).
            </div>
          </div>
          <button className="btn btn-primary" onClick={onSeedDemo} disabled={seeding}>
            {seeding ? 'Seeding Demo Data...' : 'Load Synthetic Demo Data'}
          </button>
        </div>
      )}

      <div className="grid-kpi">
        <div className="card">
          <div className="kpi-label">Active Orders</div>
          <div className="kpi-val">{orders.active_orders ?? 0}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>of {totalOrders} total orders</div>
        </div>
        <div className="card">
          <div className="kpi-label">Delayed Orders</div>
          <div className="kpi-val" style={{ color: Number(orders.delayed_orders) > 0 ? 'var(--danger)' : 'var(--success)' }}>
            {orders.delayed_orders ?? 0}
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Past due or delayed status</div>
        </div>
        <div className="card">
          <div className="kpi-label">Orders at Risk</div>
          <div className="kpi-val" style={{ color: Number(orders.orders_at_risk) > 0 ? 'var(--warn)' : 'var(--text)' }}>
            {orders.orders_at_risk ?? 0}
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Material hold / QC / due ≤48h</div>
        </div>
        <div className="card">
          <div className="kpi-label">Material Shortages</div>
          <div className="kpi-val" style={{ color: Number(inv.open_shortages) > 0 ? 'var(--warn)' : 'var(--success)' }}>
            {inv.open_shortages ?? 0}
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>{inv.total_shortage_qty ?? 0} total deficit units</div>
        </div>
        <div className="card">
          <div className="kpi-label">Quality Issues</div>
          <div className="kpi-val" style={{ color: Number(qc.open_quality_issues) > 0 ? 'var(--danger)' : 'var(--success)' }}>
            {qc.open_quality_issues ?? 0}
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>{qc.total_rework_units ?? 0} rework / {qc.total_rejected_units ?? 0} rejected</div>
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
            <div style={{ color: 'var(--danger)' }}><strong>{prod.delayed_stages ?? 0}</strong> Delayed / <strong>{prod.rework_stages ?? 0}</strong> Rework</div>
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
          <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Recent Operations & Agent Activity</h3>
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
    </div>
  );
};
