export const API_BASE =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_API_URL) || 'http://localhost:3000';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export class ApiError extends Error {
  status: number;
  payload: unknown;
  constructor(status: number, message: string, payload?: unknown) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

const TOKEN_STORAGE_KEY = 'mfg_auth_tokens_v1';

export function loadStoredTokens(): AuthTokens | null {
  try {
    const raw = window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.accessToken && parsed?.refreshToken) return parsed;
  } catch {
    // ignore storage errors
  }
  return null;
}

export function saveStoredTokens(tokens: AuthTokens | null): void {
  try {
    if (!tokens) window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    else window.sessionStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(tokens));
  } catch {
    // ignore storage errors
  }
}

export async function apiRequest<T = any>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
    onTokensRefreshed?: (t: AuthTokens | null) => void;
  } = {},
): Promise<T> {
  const { method = 'GET', body, onTokensRefreshed } = options;
  let token = options.token ?? loadStoredTokens()?.accessToken ?? null;

  const exec = async (bearer: string | null) => {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    try {
      return await fetch(`${API_BASE}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      const origin = typeof window !== 'undefined' ? window.location.origin : 'this page';
      const detail = err instanceof Error ? err.message : String(err);
      throw new ApiError(
        0,
        `Cannot reach LoomPulse Ops API at ${API_BASE}. Ensure the backend server is running and CORS allows ${origin}. (${detail})`,
      );
    }
  };

  let res = await exec(token);
  if (res.status === 401 && !path.startsWith('/auth/')) {
    const stored = loadStoredTokens();
    if (stored?.refreshToken) {
      let refRes: Response;
      try {
        refRes = await fetch(`${API_BASE}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: stored.refreshToken }),
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new ApiError(
          0,
          `Cannot reach LoomPulse Ops API at ${API_BASE} to refresh your session. (${detail})`,
        );
      }
      if (refRes.ok) {
        const nextTokens: AuthTokens = await refRes.json();
        saveStoredTokens(nextTokens);
        onTokensRefreshed?.(nextTokens);
        res = await exec(nextTokens.accessToken);
      } else {
        saveStoredTokens(null);
        onTokensRefreshed?.(null);
      }
    }
  }

  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { message: text };
  }

  if (!res.ok) {
    const msg =
      (Array.isArray(json?.message) ? json.message.join(', ') : json?.message) ||
      `Request failed (${res.status})`;
    throw new ApiError(res.status, String(msg), json);
  }

  return json as T;
}
