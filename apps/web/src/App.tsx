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
  Settings,
} from 'lucide-react';
import { apiRequest, AuthTokens, loadStoredTokens, saveStoredTokens } from './lib/api';
import { AuthGate } from './components/AuthGate';
import { DashboardView } from './components/DashboardView';
import { OrdersView } from './components/OrdersView';
import { ProductionView } from './components/ProductionView';
import { InventoryView } from './components/InventoryView';
import { AgentWorkspaceView } from './components/AgentWorkspaceView';
import { AuditView } from './components/AuditView';
import { OnboardingWizard } from './components/OnboardingWizard';

type NavTab = 'dashboard' | 'orders' | 'production' | 'inventory' | 'agent' | 'audit' | 'setup';

export const App: React.FC = () => {
  const [tokens, setTokens] = useState<AuthTokens | null>(() => loadStoredTokens());
  const [tab, setTab] = useState<NavTab>('dashboard');
  const [orgs, setOrgs] = useState<any[]>([]);
  const [orgId, setOrgId] = useState<string>('');
  const [userEmail, setUserEmail] = useState<string>('');
  const [dashboard, setDashboard] = useState<any>(null);
  const [onboardingState, setOnboardingState] = useState<any>(null);
  const [accountLoading, setAccountLoading] = useState<boolean>(Boolean(loadStoredTokens()));
  const [onboardingLoading, setOnboardingLoading] = useState(false);
  const [creatingNewOrg, setCreatingNewOrg] = useState(false);
  const [dashLoading, setDashLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [agentGoalPrompt, setAgentGoalPrompt] = useState<string | undefined>(undefined);

  const loadAccount = async (activeTokens: AuthTokens, preferredOrgId?: string) => {
    setError(null);
    setAccountLoading(true);
    try {
      const me = await apiRequest<{ user: { id: string; email: string }; organizations: any[] }>('/auth/me', {
        token: activeTokens.accessToken,
        onTokensRefreshed: setTokens,
      });
      setUserEmail(me.user.email);
      const list = me.organizations ?? [];
      setOrgs(list);
      if (list.length > 0) {
        const chosen =
          preferredOrgId && list.some((o) => (o.organization_id || o.id) === preferredOrgId)
            ? preferredOrgId
            : list[0].organization_id || list[0].id;
        setOrgId(chosen);
      } else {
        setOrgId('');
        setOnboardingState(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspace');
    } finally {
      setAccountLoading(false);
    }
  };

  useEffect(() => {
    if (tokens) {
      loadAccount(tokens);
    }
  }, [tokens?.accessToken]);

  const loadOrgWorkspace = async (targetOrgId: string) => {
    if (!targetOrgId) return;
    setOnboardingLoading(true);
    setDashLoading(true);
    setError(null);
    try {
      const [onb, dash] = await Promise.all([
        apiRequest(`/organizations/${targetOrgId}/onboarding`, { onTokensRefreshed: setTokens }),
        apiRequest(`/organizations/${targetOrgId}/dashboard`, { onTokensRefreshed: setTokens }),
      ]);
      setOnboardingState(onb);
      setDashboard(dash);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspace');
    } finally {
      setOnboardingLoading(false);
      setDashLoading(false);
    }
  };

  useEffect(() => {
    if (tokens && orgId) {
      loadOrgWorkspace(orgId);
    }
  }, [tokens?.accessToken, orgId, tab]);

  const handleOnboardingCompleted = async (completedOrgId: string) => {
    setCreatingNewOrg(false);
    if (tokens) {
      await loadAccount(tokens, completedOrgId);
    }
    setOrgId(completedOrgId);
    setTab('dashboard');
    await loadOrgWorkspace(completedOrgId);
  };

  const seedDemo = async () => {
    if (!orgId) return;
    setSeeding(true);
    setError(null);
    try {
      await apiRequest(`/organizations/${orgId}/demo/seed`, { method: 'POST', body: {} });
      await loadOrgWorkspace(orgId);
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
    setOnboardingState(null);
    setCreatingNewOrg(false);
  };

  if (!tokens) {
    return <AuthGate onAuthenticated={setTokens} />;
  }

  const onboardingCompleted = onboardingState?.onboarding?.status === 'completed';
  const showWizard =
    creatingNewOrg ||
    orgs.length === 0 ||
    tab === 'setup' ||
    (orgId && onboardingState && !onboardingCompleted);

  return (
    <div className="layout-shell">
      <aside className="sidebar">
        <div className="brand">LoomPulse Ops</div>
        <div className="brand-sub">Manufacturing Operations ERP</div>

        <nav className="nav-list">
          {[
            { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
            { id: 'orders', label: 'Orders', icon: ClipboardList },
            { id: 'production', label: 'Production', icon: Layers },
            { id: 'inventory', label: 'Inventory', icon: Boxes },
            { id: 'agent', label: 'AI Agent Workspace', icon: Bot },
            { id: 'audit', label: 'Audit History', icon: History },
            { id: 'setup', label: 'Company Setup', icon: Settings },
          ].map((item) => {
            const Icon = item.icon;
            const disabled = !orgId || (!onboardingCompleted && item.id !== 'setup');
            return (
              <button
                key={item.id}
                className={`nav-btn ${(showWizard && item.id === 'setup') || (!showWizard && tab === item.id) ? 'active' : ''}`}
                disabled={disabled}
                style={{ opacity: disabled ? 0.5 : 1 }}
                onClick={() => {
                  setCreatingNewOrg(false);
                  setTab(item.id as NavTab);
                }}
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
            {orgs.length > 0 ? (
              <select
                className="select"
                style={{ width: 280 }}
                value={orgId}
                onChange={(e) => {
                  setCreatingNewOrg(false);
                  setTab('dashboard');
                  setOrgId(e.target.value);
                }}
              >
                {orgs.map((o) => (
                  <option key={o.organization_id || o.id} value={o.organization_id || o.id}>
                    {o.legal_name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="badge badge-warn">Onboarding Required</span>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => {
                setCreatingNewOrg(true);
                setTab('setup');
              }}
            >
              <PlusCircle size={14} /> New Factory Onboarding
            </button>
          </div>

          {orgId && onboardingCompleted && (
            <button className="btn" onClick={seedDemo} disabled={seeding}>
              <Database size={14} /> {seeding ? 'Seeding...' : 'Seed Synthetic Apparel Demo'}
            </button>
          )}
        </header>

        <main className="content">
          {error && <div className="alert alert-error">{error}</div>}

          {accountLoading || (onboardingLoading && orgId && !onboardingState) ? (
            <div className="card">Loading organization workspace configuration...</div>
          ) : showWizard ? (
            <OnboardingWizard
              orgId={creatingNewOrg || orgs.length === 0 ? null : orgId}
              userEmail={userEmail}
              initialState={creatingNewOrg || orgs.length === 0 ? undefined : onboardingState}
              onCompleted={handleOnboardingCompleted}
              onCancelEdit={
                onboardingCompleted && !creatingNewOrg
                  ? () => setTab('dashboard')
                  : undefined
              }
            />
          ) : (
            <>
              {tab === 'dashboard' && (
                <DashboardView
                  data={dashboard}
                  loading={dashLoading}
                  error={error}
                  onRefresh={() => loadOrgWorkspace(orgId)}
                  onSeedDemo={seedDemo}
                  seeding={seeding}
                  onNavigateAgent={(prompt) => {
                    setAgentGoalPrompt(prompt);
                    setTab('agent');
                  }}
                  onNavigateTab={(nextTab) => setTab(nextTab)}
                  onOpenSetup={() => setTab('setup')}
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
