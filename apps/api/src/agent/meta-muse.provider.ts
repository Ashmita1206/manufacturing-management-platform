import type { ModelProvider } from '@future-agi/omega-core';
import { AppConfig } from '../config/env.config';
import type { OmegaModule } from './omega-loader';

export type MetaMuseFailureKind =
  | 'missing_api_key'
  | 'authentication_failed'
  | 'rate_limited'
  | 'timeout'
  | 'invalid_model_response'
  | 'provider_error';

export class MetaMuseError extends Error {
  readonly kind: MetaMuseFailureKind;
  readonly httpStatus: number;

  constructor(kind: MetaMuseFailureKind, httpStatus: number, message: string) {
    super(message);
    this.name = 'MetaMuseError';
    this.kind = kind;
    this.httpStatus = httpStatus;
  }
}

export function classifyProviderError(err: unknown): MetaMuseError {
  if (err instanceof MetaMuseError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();

  if (lower.includes('model_api_key') || lower.includes('no live llm api key')) {
    return new MetaMuseError('missing_api_key', 503, msg);
  }
  if (/\b401\b|\b403\b|unauthorized|invalid.*api.*key|authentication/i.test(lower)) {
    return new MetaMuseError(
      'authentication_failed',
      502,
      'Model API authentication failed (HTTP 401/403). Verify MODEL_API_KEY configuration.',
    );
  }
  if (/\b429\b|rate[- ]?limit|too many requests/i.test(lower)) {
    return new MetaMuseError('rate_limited', 429, 'Model API rate limit exceeded (HTTP 429). Retry shortly.');
  }
  if (/timeout|timed out|abort/i.test(lower)) {
    return new MetaMuseError('timeout', 504, `Model API request timed out (${msg}).`);
  }
  if (/invalid.*response|unexpected token|json|choices/i.test(lower)) {
    return new MetaMuseError('invalid_model_response', 502, `Model API returned an invalid payload (${msg}).`);
  }
  return new MetaMuseError('provider_error', 502, `Model provider failed: ${msg}`);
}

const UNSUPPORTED_MUSE_FIELDS = ['reasoning_effort', 'stop', 'logit_bias', 'logprobs', 'top_logprobs'];

/**
 * Wraps fetch to guarantee Meta Muse API protocol compliance:
 * - strips parameters rejected with HTTP 400 by muse-spark-1.3 (e.g. reasoning_effort, stop, logit_bias, logprobs)
 * - enforces request timeout cleanly
 * - validates response JSON structure before passing back to Omega
 * - never echoes API keys or Authorization headers in thrown error messages
 */
export function buildMetaMuseFetch(baseFetch: typeof fetch, timeoutMs: number): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let nextInit = init;
    if (typeof init?.body === 'string') {
      try {
        const parsed = JSON.parse(init.body);
        if (parsed && typeof parsed === 'object') {
          for (const f of UNSUPPORTED_MUSE_FIELDS) {
            delete parsed[f];
          }
          nextInit = { ...init, body: JSON.stringify(parsed) };
        }
      } catch {
        // leave body unchanged if non-JSON
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
    if (init?.signal) {
      if (init.signal.aborted) controller.abort(init.signal.reason);
      else init.signal.addEventListener('abort', () => controller.abort(init.signal?.reason), { once: true });
    }

    try {
      const res = await baseFetch(input, { ...nextInit, signal: controller.signal });
      if (res.status === 401 || res.status === 403) {
        throw new MetaMuseError(
          'authentication_failed',
          502,
          `Meta Model API authentication rejected (HTTP ${res.status}). Check MODEL_API_KEY.`,
        );
      }
      if (res.status === 429) {
        const bodyText = await res.text().catch(() => '');
        return new Response(bodyText || JSON.stringify({ error: { message: 'Rate limit exceeded' } }), {
          status: 429,
          headers: res.headers,
        });
      }
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        const cleanBody = errBody.slice(0, 300).replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
        return new Response(cleanBody, { status: res.status, headers: res.headers });
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/event-stream')) {
        return res;
      }

      const rawText = await res.text();
      let payload: any;
      try {
        payload = JSON.parse(rawText);
      } catch {
        throw new MetaMuseError('invalid_model_response', 502, 'Meta Model API returned non-JSON response');
      }
      if (!payload || !Array.isArray(payload.choices) || !payload.choices[0]?.message) {
        throw new MetaMuseError(
          'invalid_model_response',
          502,
          'Meta Model API response missing expected choices[0].message payload',
        );
      }
      return new Response(rawText, {
        status: res.status,
        statusText: res.statusText,
        headers: { 'content-type': 'application/json' },
      });
    } catch (err) {
      if (err instanceof MetaMuseError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      if (controller.signal.aborted || /abort|timeout/i.test(msg)) {
        throw new MetaMuseError('timeout', 504, `Meta Model API request timed out after ${timeoutMs}ms`);
      }
      throw new MetaMuseError('provider_error', 502, `Meta Model API transport error: ${msg}`);
    } finally {
      clearTimeout(timer);
    }
  }) as typeof fetch;
}

export function createMetaMuseOmegaProvider(
  om: OmegaModule,
  config: AppConfig,
  options?: {
    fetchImpl?: typeof fetch;
    retry?: false | { maxRetries?: number; initialDelayMs?: number; maxDelayMs?: number };
    apiKeyOverride?: string;
  },
): ModelProvider {
  const apiKey = options?.apiKeyOverride ?? config.modelApiKey;
  if (!apiKey) {
    throw new MetaMuseError(
      'missing_api_key',
      503,
      'MODEL_API_KEY is missing. Configure MODEL_API_KEY, OMEGA_MODEL, and OMEGA_MODEL_BASE_URL in apps/api/.env.',
    );
  }

  return om.chatCompletionsModel({
    id: `meta:${config.omegaModel}`,
    model: config.omegaModel,
    baseUrl: config.omegaModelBaseUrl,
    apiKey,
    timeoutMs: config.omegaModelTimeoutMs,
    totalTimeoutMs: config.omegaModelTimeoutMs * 2,
    reasoningField: 'none',
    supportsToolChoice: true,
    supportsToolChoiceNone: false,
    strictTools: null,
    supportsTemperature: false,
    retry:
      options?.retry === false
        ? false
        : {
            maxRetries: options?.retry?.maxRetries ?? 2,
            baseDelayMs: options?.retry?.initialDelayMs ?? 300,
            maxDelayMs: options?.retry?.maxDelayMs ?? 1500,
          },
    fetch: buildMetaMuseFetch(options?.fetchImpl ?? globalThis.fetch, config.omegaModelTimeoutMs),
  });
}
