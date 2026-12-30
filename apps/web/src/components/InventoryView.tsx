import React, { useEffect, useState } from 'react';
import { apiRequest } from '../lib/api';

interface Props {
  orgId: string;
}

export const InventoryView: React.FC<Props> = ({ orgId }) => {
  const [stock, setStock] = useState<any[]>([]);
  const [shortages, setShortages] = useState<any[]>([]);
  const [receipts, setReceipts] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [receiptForm, setReceiptForm] = useState({ materialId: '', receiptNumber: '', expectedQuantity: 100, receivedQuantity: 100, supplierReference: '' });

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const [st, sh, rc] = await Promise.all([
        apiRequest(`/organizations/${orgId}/inventory/stock`),
        apiRequest(`/organizations/${orgId}/inventory/shortages`),
        apiRequest(`/organizations/${orgId}/inventory/receipts`),
      ]);
      setStock(st ?? []);
      setShortages(sh ?? []);
      setReceipts(rc ?? []);
      if (!receiptForm.materialId && st?.[0]?.material_id) {
        setReceiptForm((prev) => ({ ...prev, materialId: st[0].material_id }));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load inventory');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, [orgId]);

  const recordReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/organizations/${orgId}/inventory/receipts`, {
        method: 'POST',
        body: {
          materialId: receiptForm.materialId,
          receiptNumber: receiptForm.receiptNumber,
          expectedQuantity: Number(receiptForm.expectedQuantity),
          receivedQuantity: Number(receiptForm.receivedQuantity),
          supplierReference: receiptForm.supplierReference || undefined,
        },
      });
      setNotice(`Recorded receipt ${receiptForm.receiptNumber.toUpperCase()} cleanly.`);
      setReceiptForm((prev) => ({ ...prev, receiptNumber: '', supplierReference: '' }));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record receipt');
    }
  };

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-info">{notice}</div>}

      <div className="card">
        <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Open Material Shortages ({shortages.length})</h3>
        {loading && shortages.length === 0 ? (
          <div>Loading...</div>
        ) : shortages.length === 0 ? (
          <div style={{ color: 'var(--success)', fontSize: 13 }}>All allocated materials are currently covered by reserved stock.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Material</th>
                  <th>Required / Reserved</th>
                  <th>Shortage</th>
                  <th>Available Stock</th>
                  <th>Supplier & Incoming PO</th>
                </tr>
              </thead>
              <tbody>
                {shortages.map((sh) => (
                  <tr key={sh.id}>
                    <td className="mono" style={{ fontWeight: 700 }}>{sh.order_number}</td>
                    <td>{sh.material_name} <div className="mono" style={{ color: 'var(--muted)' }}>{sh.sku}</div></td>
                    <td>{sh.reserved_quantity} / {sh.required_quantity} {sh.unit_of_measurement}</td>
                    <td><span className="badge badge-danger">{sh.shortage_quantity} {sh.unit_of_measurement}</span></td>
                    <td><strong>{sh.available_quantity}</strong> {sh.unit_of_measurement}</td>
                    <td style={{ fontSize: 12 }}>
                      <div>{sh.default_supplier_name ?? 'No default supplier'}</div>
                      {(sh.incoming_receipts ?? []).map((r: any) => (
                        <div key={r.id} className="mono" style={{ color: r.expected_date ? 'var(--info)' : 'var(--warn)' }}>
                          {r.receipt_number}: {r.received_quantity}/{r.expected_quantity} (ETA: {r.expected_date ? String(r.expected_date).slice(0, 10) : 'UNSET'})
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="grid-2">
        <div className="card">
          <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>Warehouse Stock Balances ({stock.length})</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Material</th>
                  <th>Available</th>
                  <th>Reserved</th>
                  <th>Total Shortage</th>
                </tr>
              </thead>
              <tbody>
                {stock.map((s) => (
                  <tr key={s.material_id}>
                    <td>
                      <div>{s.name}</div>
                      <div className="mono" style={{ color: 'var(--muted)' }}>{s.sku} · {s.unit_of_measurement}</div>
                    </td>
                    <td><strong>{s.available_quantity}</strong></td>
                    <td>{s.reserved_quantity}</td>
                    <td>
                      {Number(s.total_shortage_quantity) > 0 ? (
                        <span className="badge badge-danger">{s.total_shortage_quantity}</span>
                      ) : (
                        <span className="badge badge-success">0</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card" style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>Record Material Receipt</h3>
          <form onSubmit={recordReceipt} style={{ display: 'grid', gap: 10 }}>
            <select className="select" required value={receiptForm.materialId} onChange={(e) => setReceiptForm({ ...receiptForm, materialId: e.target.value })}>
              <option value="">Select material...</option>
              {stock.map((s) => (
                <option key={s.material_id} value={s.material_id}>{s.name} ({s.sku})</option>
              ))}
            </select>
            <input className="input" required placeholder="Receipt # (e.g. GRN-2026-09)" value={receiptForm.receiptNumber} onChange={(e) => setReceiptForm({ ...receiptForm, receiptNumber: e.target.value })} />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <input className="input" type="number" min={0} step="0.01" required placeholder="Expected qty" value={receiptForm.expectedQuantity} onChange={(e) => setReceiptForm({ ...receiptForm, expectedQuantity: Number(e.target.value) })} />
              <input className="input" type="number" min={0} step="0.01" required placeholder="Received qty" value={receiptForm.receivedQuantity} onChange={(e) => setReceiptForm({ ...receiptForm, receivedQuantity: Number(e.target.value) })} />
            </div>
            <input className="input" placeholder="Supplier reference (optional)" value={receiptForm.supplierReference} onChange={(e) => setReceiptForm({ ...receiptForm, supplierReference: e.target.value })} />
            <button type="submit" className="btn btn-primary">Record Receipt into Stock</button>
          </form>

          <div>
            <h4 style={{ margin: '8px 0', fontSize: 14 }}>Recent Material Receipts ({receipts.length})</h4>
            {receipts.slice(0, 6).map((r) => (
              <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--border)', fontSize: 12 }}>
                <span><strong className="mono">{r.receipt_number}</strong> · {r.material_name}</span>
                <span>{r.received_quantity}/{r.expected_quantity} ({r.status})</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
