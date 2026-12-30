import React, { useState } from 'react';
import { Factory, ShieldCheck } from 'lucide-react';
import { apiRequest, AuthTokens, saveStoredTokens } from '../lib/api';

interface Props {
  onAuthenticated: (tokens: AuthTokens) => void;
}

export const AuthGate: React.FC<Props> = ({ onAuthenticated }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 10) {
      setError('Password must be at least 10 characters.');
      return;
    }
    setBusy(true);
    try {
      const path = mode === 'login' ? '/auth/login' : '/auth/register';
      const tokens = await apiRequest<AuthTokens>(path, {
        method: 'POST',
        body: { email: email.trim(), password },
      });
      saveStoredTokens(tokens);
      onAuthenticated(tokens);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 20 }}>
      <div className="card" style={{ width: '100%', maxWidth: 440, padding: 28 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
          <Factory size={26} color="#1d4ed8" />
          <h1 style={{ margin: 0, fontSize: 22 }}>LoomPulse Ops</h1>
        </div>
        <p style={{ margin: '0 0 18px', color: 'var(--muted)', fontSize: 13 }}>
          AI-Powered Manufacturing Management Platform with Omega Durable Recovery & TraceAI Verification.
        </p>

        <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
          <button
            type="button"
            className={`btn ${mode === 'login' ? 'btn-primary' : ''}`}
            style={{ flex: 1 }}
            onClick={() => setMode('login')}
          >
            Sign In
          </button>
          <button
            type="button"
            className={`btn ${mode === 'register' ? 'btn-primary' : ''}`}
            style={{ flex: 1 }}
            onClick={() => setMode('register')}
          >
            Create Account
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        <form onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
          <label style={{ fontSize: 13, fontWeight: 600 }}>
            Work Email
            <input
              className="input"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="manager@factory.example"
              style={{ marginTop: 4 }}
            />
          </label>
          <label style={{ fontSize: 13, fontWeight: 600 }}>
            Password (min 10 characters)
            <input
              className="input"
              type="password"
              required
              minLength={10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 10 characters"
              style={{ marginTop: 4 }}
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy} style={{ padding: '10px 14px', marginTop: 4 }}>
            {busy ? 'Authenticating...' : mode === 'login' ? 'Sign In to Workspace' : 'Register & Continue'}
          </button>
        </form>

        <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border)', display: 'flex', gap: 8, fontSize: 12, color: 'var(--muted)' }}>
          <ShieldCheck size={16} />
          <span>Multi-tenant PostgreSQL RLS + JWT Rotation + Approval-Gated AI Agent</span>
        </div>
      </div>
    </div>
  );
};
