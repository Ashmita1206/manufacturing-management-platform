import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  ClipboardList,
  Layers,
  Boxes,
  Bot,
  History,
  LogOut,
  PlusCircle,
  Database,
} from 'lucide-react';
import { apiRequest, AuthTokens, loadStoredTokens, saveStoredTokens } from './lib/api';
import { AuthGate } from './components/AuthGate';
import { DashboardView } from './components/DashboardView';
import { OrdersView } from './components/OrdersView';
import { ProductionView } from './components/ProductionView';
import { InventoryView } from './components/InventoryView';
import { AgentWorkspaceView } from './components/AgentWorkspaceView';
import { AuditView } from './components/AuditView';

type NavTab = 'dashboard' | 'orders' | 'production' | 'inventory' | 'agent' | 'audit';

export const App: React.FC = () => {
  const [tokens, setTokens] = useState<AuthTokens | null>(() => loadStoredTokens());
  const [tab, setTab] = useState<NavTab>('dashboard');
  const [orgs, setOrgs] = useState<any[]>([]);
  const [orgId, setOrgId] = useState<string>('');
  const [userEmail, setUserEmail] = useState<string>('');
  const [dashboard, setDashboard] = useState<any>(null);
  const [dashLoading, setDashLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [newOrgName, setNewOrgName] = useState('');
  const [agentGoalPrompt, setAgentGoalPrompt] = useState<string | undefined>(undefined);

  const loadAccount = async (activeTokens: AuthTokens) => {
    setError(null);
    try {
      const me = await apiRequest<{ user: { id: string; email: string }; organizations: any[] }>('/auth/me', {
        token: activeTokens.accessToken,
        onTokensRefreshed: setTokens,
      });
      setUserEmail(me.user.email);
      const list = me.organizations ?? [];
      setOrgs(list);
      if (list.length > 0) {
        const firstId = list[0].organization_id || list[0].id;
        setOrgId((prev) => (prev && list.some((o) => (o.organization_id || o.id) === prev) ? prev : firstId));
      } else {
        setOrgId('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspace');
    }
  };

  useEffect(() => {
    if (tokens) {
      loadAccount(tokens);
    }
  }, [tokens?.accessToken]);

  const loadDashboard = async (targetOrgId: string) => {
    if (!targetOrgId) return;
    setDashLoading(true);
    setError(null);
    try {
      const d = await apiRequest(`/organizations/${targetOrgId}/dashboard`, { onTokensRefreshed: setTokens });
      setDashboard(d);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setDashLoading(false);
    }
  };

  useEffect(() => {
    if (tokens && orgId) {
      loadDashboard(orgId);
    }
  }, [tokens?.accessToken, orgId, tab]);

  const createOrganization = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newOrgName.trim()) return;
    setError(null);
    try {
      const res = await apiRequest<{ id: string }>('/organizations', {
        method: 'POST',
        body: { legalName: newOrgName.trim() },
      });
      setNewOrgName('');
      if (tokens) await loadAccount(tokens);
      setOrgId(res.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create organization');
    }
  };

  const seedDemo = async () => {
    if (!orgId) return;
    setSeeding(true);
    setError(null);
    try {
      await apiRequest(`/organizations/${orgId}/demo/seed`, { method: 'POST', body: {} });
      await loadDashboard(orgId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to seed demo data');
    } finally {
      setSeeding(false);
    }
  };

  const handleLogout = async () => {
    try {
      if (tokens?.refreshToken) {
        await apiRequest('/auth/logout', { method: 'POST', body: { refreshToken: tokens.refreshToken } });
      }
    } catch {
      // ignore logout transport failures
    }
    saveStoredTokens(null);
    setTokens(null);
    setOrgs([]);
    setOrgId('');
    setDashboard(null);
  };

  if (!tokens) {
    return <AuthGate onAuthenticated={setTokens} />;
  }

  return (
    <div className="layout-shell">
      <aside className="sidebar">
        <div className="brand">LoomPulse Ops</div>
        <div className="brand-sub">Apparel Recovery Platform</div>

        <nav className="nav-list">
          {[
            { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
            { id: 'orders', label: 'Orders', icon: ClipboardList },
            { id: 'production', label: 'Production', icon: Layers },
            { id: 'inventory', label: 'Inventory', icon: Boxes },
            { id: 'agent', label: 'AI Agent Workspace', icon: Bot },
            { id: 'audit', label: 'Audit History', icon: History },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                className={`nav-btn ${tab === item.id ? 'active' : ''}`}
                onClick={() => setTab(item.id as NavTab)}
              >
                <Icon size={16} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div style={{ marginTop: 'auto', display: 'grid', gap: 10 }}>
          <div style={{ fontSize: 12, color: '#94a3b8', padding: '0 6px', wordBreak: 'break-all' }}>{userEmail}</div>
          <button className="nav-btn" onClick={handleLogout}>
            <LogOut size={16} /> Sign Out
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 15 }}>Organization:</strong>
            {orgs.length > 0 && (
              <select
                className="select"
                style={{ width: 280 }}
                value={orgId}
                onChange={(e) => setOrgId(e.target.value)}
              >
                {orgs.map((o) => (
                  <option key={o.organization_id || o.id} value={o.organization_id || o.id}>
                    {o.legal_name} ({o.role_name ?? 'Owner'})
                  </option>
                ))}
              </select>
            )}
            <form onSubmit={createOrganization} style={{ display: 'flex', gap: 6 }}>
              <input
                className="input"
                style={{ width: 210 }}
                placeholder="New factory / org name..."
                value={newOrgName}
                onChange={(e) => setNewOrgName(e.target.value)}
              />
              <button type="submit" className="btn">
                <PlusCircle size={14} /> Create Org
              </button>
            </form>
          </div>

          {orgId && (
            <button className="btn" onClick={seedDemo} disabled={seeding}>
              <Database size={14} /> {seeding ? 'Seeding...' : 'Seed Synthetic Apparel Demo'}
            </button>
          )}
        </header>

        <main className="content">
          {error && <div className="alert alert-error">{error}</div>}

          {!orgId ? (
            <div className="card">
              <h3 style={{ margin: '0 0 8px' }}>Welcome to LoomPulse Ops</h3>
              <p style={{ margin: 0, color: 'var(--muted)', fontSize: 14 }}>
                Create your manufacturing organization above to initialize workflows, inventory, orders, and the AI Production Recovery Agent.
              </p>
            </div>
          ) : (
            <>
              {tab === 'dashboard' && (
                <DashboardView
                  data={dashboard}
                  loading={dashLoading}
                  error={error}
                  onRefresh={() => loadDashboard(orgId)}
                  onSeedDemo={seedDemo}
                  seeding={seeding}
                  onNavigateAgent={(prompt) => {
                    setAgentGoalPrompt(prompt);
                    setTab('agent');
                  }}
                />
              )}
              {tab === 'orders' && (
                <OrdersView
                  orgId={orgId}
                  onInvestigateOrder={(orderNo) => {
                    setAgentGoalPrompt(`Order ${orderNo} needs investigation. Diagnose bottlenecks and propose a safe recovery plan.`);
                    setTab('agent');
                  }}
                />
              )}
              {tab === 'production' && <ProductionView orgId={orgId} />}
              {tab === 'inventory' && <InventoryView orgId={orgId} />}
              {tab === 'agent' && <AgentWorkspaceView orgId={orgId} initialGoal={agentGoalPrompt} />}
              {tab === 'audit' && <AuditView orgId={orgId} />}
            </>
          )}
        </main>
      </div>
    </div>
  );
};
