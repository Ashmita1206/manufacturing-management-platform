import React, { useEffect, useState } from 'react';
import { apiRequest } from '../lib/api';

interface Props {
  orgId: string;
}

export const ProductionView: React.FC<Props> = ({ orgId }) => {
  const [workflows, setWorkflows] = useState<any[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [delayedStages, setDelayedStages] = useState<any[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const [wf, bt, dl, dp] = await Promise.all([
        apiRequest(`/organizations/${orgId}/production-workflows`),
        apiRequest(`/organizations/${orgId}/production/batches`),
        apiRequest(`/organizations/${orgId}/production/delayed-stages`),
        apiRequest(`/organizations/${orgId}/departments`),
      ]);
      setWorkflows(wf ?? []);
      setBatches(bt ?? []);
      setDelayedStages(dl ?? []);
      setDepartments(dp ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load production state');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, [orgId]);

  const logPartialProgress = async (stageInstanceId: string, qty: number) => {
    setError(null);
    setUpdateMsg(null);
    try {
      await apiRequest(`/organizations/${orgId}/production/stages/${stageInstanceId}/progress`, {
        method: 'POST',
        body: { completedDelta: qty, notes: 'Logged from Production floor view' },
      });
      setUpdateMsg(`Recorded +${qty} completed units.`);
      await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update stage progress');
    }
  };

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {error && <div className="alert alert-error">{error}</div>}
      {updateMsg && <div className="alert alert-info">{updateMsg}</div>}

      <div className="grid-2">
        <div className="card">
          <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Delayed & Rework Bottleneck Stages ({delayedStages.length})</h3>
          {loading && delayedStages.length === 0 ? (
            <div>Loading...</div>
          ) : delayedStages.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>No delayed or rework stages currently flagged.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Stage & Dept</th>
                    <th>Pending</th>
                    <th>Rework</th>
                    <th>Status / Quick Action</th>
                  </tr>
                </thead>
                <tbody>
                  {delayedStages.map((s) => (
                    <tr key={s.id}>
                      <td className="mono" style={{ fontWeight: 700 }}>{s.order_number}</td>
                      <td>
                        <div><strong>{s.stage_name}</strong> ({s.department_name ?? 'Unassigned'})</div>
                        <div style={{ fontSize: 11, color: 'var(--danger)' }}>{s.delay_reason ?? 'Past planned end timestamp'}</div>
                      </td>
                      <td>{s.pending_quantity} pcs</td>
                      <td>{s.rework_quantity} pcs</td>
                      <td>
                        <span className="badge badge-danger" style={{ marginRight: 6 }}>{s.status}</span>
                        {Number(s.pending_quantity) >= 10 && (
                          <button className="btn" style={{ padding: '4px 8px', fontSize: 12 }} onClick={() => logPartialProgress(s.id, 10)}>
                            +10 pcs
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Departments & Daily Capacities ({departments.length})</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Department</th>
                  <th>Daily Capacity</th>
                </tr>
              </thead>
              <tbody>
                {departments.map((d) => (
                  <tr key={d.id}>
                    <td className="mono">{d.code}</td>
                    <td>{d.name}</td>
                    <td><strong>{d.daily_capacity_units}</strong> units/day</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="card">
        <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Configurable Production Workflows ({workflows.length})</h3>
        {workflows.map((wf) => (
          <div key={wf.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
            <div style={{ fontWeight: 700 }}>{wf.name} <span className="badge badge-info">{wf.industry}</span></div>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 8 }}>{wf.description}</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {(wf.stages ?? []).map((st: any) => (
                <div key={st.id} style={{ padding: '6px 10px', background: 'var(--surface-alt)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }}>
                  <strong>{st.position}. {st.name}</strong> ({st.department_code ?? 'ANY'}) {st.needs_qc ? '· QC Gate' : ''}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="card">
        <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Active Production Batches ({batches.length})</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Batch #</th>
                <th>Order #</th>
                <th>Planned Qty</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.id}>
                  <td className="mono">{b.batch_number}</td>
                  <td className="mono">{b.order_number}</td>
                  <td>{b.planned_quantity}</td>
                  <td><span className="badge badge-info">{b.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
