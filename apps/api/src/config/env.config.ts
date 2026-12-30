export interface AppConfig {
  databaseUrl: string;
  jwtSecret: string;
  port: number;
  rateLimit: number;
  dbPoolMax: number;
  omegaModel: string;
  omegaModelBaseUrl: string;
  omegaModelTimeoutMs: number;
  omegaMaxToolCalls: number;
  modelApiKey?: string;
  openaiApiKey?: string;
  fiApiKey?: string;
  fiSecretKey?: string;
  qdrantUrl?: string;
  qdrantApiKey?: string;
  qdrantCollection: string;
  qdrantInferenceModel: string;
  trajectdbUrl?: string;
  trajectdbApiKey?: string;
  corsOrigin: string;
}

export function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  name: string,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) throw new Error(`${name} must be a positive integer`);
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be between 1 and ${max}`);
  }
  return value;
}

export function loadConfig(): AppConfig {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl || !/^postgres(ql)?:\/\//i.test(databaseUrl)) {
    throw new Error('DATABASE_URL must be set to a valid postgres:// or postgresql:// connection string');
  }
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret || jwtSecret.trim().length < 32) {
    throw new Error('JWT_SECRET must be at least 32 non-whitespace characters');
  }
  const modelApiKey =
    process.env.MODEL_API_KEY?.trim() || process.env.OMEGA_MODEL_API_KEY?.trim() || undefined;
  return {
    databaseUrl,
    jwtSecret,
    port: parsePositiveInt(process.env.PORT, 3000, 'PORT', 65535),
    rateLimit: parsePositiveInt(process.env.RATE_LIMIT, 30, 'RATE_LIMIT', 1_000_000),
    dbPoolMax: parsePositiveInt(process.env.DB_POOL_MAX, 20, 'DB_POOL_MAX', 100),
    omegaModel: process.env.OMEGA_MODEL?.trim() || 'muse-spark-1.3',
    omegaModelBaseUrl: (process.env.OMEGA_MODEL_BASE_URL?.trim() || 'https://api.meta.ai/v1').replace(/\/+$/, ''),
    omegaModelTimeoutMs: parsePositiveInt(process.env.OMEGA_MODEL_TIMEOUT_MS, 25_000, 'OMEGA_MODEL_TIMEOUT_MS', 120_000),
    omegaMaxToolCalls: parsePositiveInt(process.env.OMEGA_MAX_TOOL_CALLS, 8, 'OMEGA_MAX_TOOL_CALLS', 25),
    modelApiKey,
    openaiApiKey: process.env.OPENAI_API_KEY?.trim() || undefined,
    fiApiKey: process.env.FI_API_KEY?.trim() || undefined,
    fiSecretKey: process.env.FI_SECRET_KEY?.trim() || undefined,
    qdrantUrl: process.env.QDRANT_URL?.trim()?.replace(/\/+$/, '') || undefined,
    qdrantApiKey: process.env.QDRANT_API_KEY?.trim() || undefined,
    qdrantCollection: process.env.QDRANT_COLLECTION?.trim() || 'manufacturing_sops_v1',
    qdrantInferenceModel: process.env.QDRANT_INFERENCE_MODEL?.trim() || 'sentence-transformers/all-minilm-l6-v2',
    trajectdbUrl:
      (process.env.TRAJECTDB_URL?.trim() || process.env.OMEGA_TRAJECTDB_URL?.trim())?.replace(/\/+$/, '') || undefined,
    trajectdbApiKey:
      process.env.TRAJECTDB_API_KEY?.trim() || process.env.OMEGA_TRAJECTDB_API_KEY?.trim() || undefined,
    corsOrigin:
      process.env.CORS_ORIGIN?.trim() ||
      'http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174',
  };
}

export function formatError(err: unknown): string {
  if (err instanceof AggregateError) {
    const parts = err.errors.map((e) => formatError(e)).filter(Boolean);
    return err.message || parts.join('; ') || err.name;
  }
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    return err.message || (code ? `${err.name} (${code})` : err.name);
  }
  return String(err);
}
