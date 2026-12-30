import React, { useEffect, useState } from 'react';
import { Search, Sparkles, Plus } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface Props {
  orgId: string;
  onInvestigateOrder: (orderNumber: string) => void;
}

const badgeClass = (status: string) => {
  if (status === 'delayed' || status === 'rejected' || status === 'cancelled') return 'badge-danger';
  if (status === 'material_pending' || status === 'qc_hold' || status === 'rework') return 'badge-warn';
  if (status === 'completed' || status === 'ready_for_dispatch' || status === 'dispatched') return 'badge-success';
  return 'badge-info';
};

export const OrdersView: React.FC<Props> = ({ orgId, onInvestigateOrder }) => {
  const [orders, setOrders] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [delayedOnly, setDelayedOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [newOrder, setNewOrder] = useState({ orderNumber: '', buyerName: '', productDescription: '', quantity: 100, expectedDeliveryDate: '' });

  const loadOrders = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (statusFilter) qs.set('status', statusFilter);
      if (delayedOnly) qs.set('delayedOnly', 'true');
      const data = await apiRequest(`/organizations/${orgId}/orders?${qs.toString()}`);
      setOrders(data.items ?? []);
      if (!selectedId && data.items?.[0]?.id) {
        setSelectedId(data.items[0].id);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load orders');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOrders();
  }, [orgId, statusFilter, delayedOnly]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    apiRequest(`/organizations/${orgId}/orders/${selectedId}`)
      .then(setDetail)
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load order detail'));
  }, [orgId, selectedId]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await apiRequest(`/organizations/${orgId}/orders`, {
        method: 'POST',
        body: {
          orderNumber: newOrder.orderNumber,
          buyerName: newOrder.buyerName,
          productDescription: newOrder.productDescription,
          quantity: Number(newOrder.quantity),
          expectedDeliveryDate: newOrder.expectedDeliveryDate || undefined,
        },
      });
      setShowCreate(false);
      setNewOrder({ orderNumber: '', buyerName: '', productDescription: '', quantity: 100, expectedDeliveryDate: '' });
      await loadOrders();
      setSelectedId(res.order.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create order');
    }
  };

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {error && <div className="alert alert-error">{error}</div>}

      <div className="card" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', flex: 1 }}>
          <div style={{ position: 'relative', minWidth: 220 }}>
            <input
              className="input"
              placeholder="Search order # or buyer..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && loadOrders()}
            />
          </div>
          <select className="select" style={{ width: 180 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All statuses</option>
            <option value="received">Received</option>
            <option value="material_pending">Material Pending</option>
            <option value="in_production">In Production</option>
            <option value="qc_hold">QC Hold</option>
            <option value="delayed">Delayed</option>
            <option value="ready_for_dispatch">Ready for Dispatch</option>
            <option value="dispatched">Dispatched</option>
          </select>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            <input type="checkbox" checked={delayedOnly} onChange={(e) => setDelayedOnly(e.target.checked)} />
            Delayed Only
          </label>
          <button className="btn" onClick={loadOrders}><Search size={14} /> Filter</button>
        </div>
        <button className="btn btn-primary" onClick={() => setShowCreate((v) => !v)}>
          <Plus size={14} /> New Order
        </button>
      </div>

      {showCreate && (
        <form className="card" onSubmit={handleCreate} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
          <input className="input" required placeholder="Order # (e.g. ORD-1050)" value={newOrder.orderNumber} onChange={(e) => setNewOrder({ ...newOrder, orderNumber: e.target.value })} />
          <input className="input" required placeholder="Buyer Name" value={newOrder.buyerName} onChange={(e) => setNewOrder({ ...newOrder, buyerName: e.target.value })} />
          <input className="input" required placeholder="Apparel Style Description" value={newOrder.productDescription} onChange={(e) => setNewOrder({ ...newOrder, productDescription: e.target.value })} />
          <input className="input" type="number" min={1} required value={newOrder.quantity} onChange={(e) => setNewOrder({ ...newOrder, quantity: Number(e.target.value) })} />
          <input className="input" type="date" value={newOrder.expectedDeliveryDate} onChange={(e) => setNewOrder({ ...newOrder, expectedDeliveryDate: e.target.value })} />
          <button type="submit" className="btn btn-primary">Create Order</button>
        </form>
      )}

      <div className="grid-2">
        <div className="card">
          <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Manufacturing Orders ({orders.length})</h3>
          {loading ? (
            <div>Loading orders...</div>
          ) : orders.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>No matching orders found.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Buyer & Style</th>
                    <th>Qty</th>
                    <th>Due Date</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((o) => {
                    const dueStr = o.expected_delivery_date ? String(o.expected_delivery_date).slice(0, 10) : 'Unset';
                    const isOverdue = o.expected_delivery_date && dueStr < new Date().toISOString().slice(0, 10) && !['dispatched', 'cancelled'].includes(o.status);
                    return (
                      <tr
                        key={o.id}
                        onClick={() => setSelectedId(o.id)}
                        style={{
                          cursor: 'pointer',
                          background: o.id === selectedId ? '#eff6ff' : undefined,
                        }}
                      >
                        <td className="mono" style={{ fontWeight: 700 }}>{o.order_number}</td>
                        <td>
                          <div>{o.buyer_name}</div>
                          <div style={{ fontSize: 12, color: 'var(--muted)' }}>{o.product_description}</div>
                        </td>
                        <td>{o.quantity}</td>
                        <td style={{ color: isOverdue ? 'var(--danger)' : undefined, fontWeight: isOverdue ? 600 : 400 }}>
                          {dueStr} {isOverdue ? '(OVERDUE)' : ''}
                        </td>
                        <td><span className={`badge ${badgeClass(o.status)}`}>{o.status.replace(/_/g, ' ')}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          {!detail ? (
            <div style={{ color: 'var(--muted)', fontSize: 13 }}>Select an order to inspect stage-by-stage progress, material shortages, and QC holds.</div>
          ) : (
            <div style={{ display: 'grid', gap: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 17 }}>{detail.order.order_number} — {detail.order.buyer_name}</h3>
                  <div style={{ fontSize: 13, color: 'var(--muted)' }}>{detail.order.product_description}</div>
                </div>
                <button className="btn btn-primary" onClick={() => onInvestigateOrder(detail.order.order_number)}>
                  <Sparkles size={14} /> AI Investigate
                </button>
              </div>

              <div>
                <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Stage-wise Quantity Tracking</h4>
                {detail.stageInstances?.length === 0 ? (
                  <div style={{ fontSize: 13, color: 'var(--muted)' }}>No production batch started for this order yet.</div>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Stage</th>
                          <th>Status</th>
                          <th>Completed / Planned</th>
                          <th>Rework / Rej</th>
                          <th>Dept</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.stageInstances.map((st: any) => (
                          <tr key={st.id}>
                            <td>
                              <strong>{st.position}. {st.stage_name}</strong>
                              {st.delay_reason && <div style={{ fontSize: 11, color: 'var(--danger)' }}>{st.delay_reason}</div>}
                            </td>
                            <td><span className={`badge ${badgeClass(st.status)}`}>{st.status}</span></td>
                            <td>{st.completed_quantity} / {st.planned_quantity}</td>
                            <td>{st.rework_quantity} / {st.rejected_quantity}</td>
                            <td style={{ fontSize: 12 }}>{st.department_name ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {detail.materialAllocations?.length > 0 && (
                <div>
                  <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Material Allocations</h4>
                  {detail.materialAllocations.map((ma: any) => (
                    <div key={ma.id} style={{ fontSize: 13, padding: '6px 0', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between' }}>
                      <span>{ma.material_name} ({ma.sku})</span>
                      <span>
                        Reserved: <strong>{ma.reserved_quantity}/{ma.required_quantity}</strong>{' '}
                        {Number(ma.shortage_quantity) > 0 && <span className="badge badge-danger">Short: {ma.shortage_quantity}</span>}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
