import React, { useEffect, useState } from 'react';
import { apiRequest } from '../lib/api';

interface Props {
  orgId: string;
}

export const AuditView: React.FC<Props> = ({ orgId }) => {
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<any[]>(`/organizations/${orgId}/audit-logs?limit=100`);
      setLogs(data ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load audit logs');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [orgId]);

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <h3 style={{ margin: 0, fontSize: 16 }}>Compliance & Operations Audit Trail ({logs.length})</h3>
        <button className="btn" onClick={load}>Refresh</button>
      </div>
      {error && <div className="alert alert-error">{error}</div>}
      {loading && logs.length === 0 ? (
        <div>Loading audit history...</div>
      ) : logs.length === 0 ? (
        <div style={{ color: 'var(--muted)', fontSize: 13 }}>No audit events recorded yet.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Resource</th>
                <th>Status</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((row) => (
                <tr key={row.id}>
                  <td style={{ fontSize: 12, color: 'var(--muted)' }}>{new Date(row.created_at).toLocaleString()}</td>
                  <td><span className="badge badge-neutral">{row.actor_type}</span></td>
                  <td className="mono">{row.action}</td>
                  <td className="mono" style={{ fontSize: 12 }}>{row.resource_type}</td>
                  <td>
                    <span className={`badge ${row.status === 'success' ? 'badge-success' : row.status === 'pending_approval' ? 'badge-warn' : 'badge-danger'}`}>
                      {row.status}
                    </span>
                  </td>
                  <td className="mono" style={{ maxWidth: 420, wordBreak: 'break-word' }}>
                    {JSON.stringify(row.details)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
