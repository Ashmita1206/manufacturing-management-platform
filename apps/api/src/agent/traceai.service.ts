import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { trace as otelTrace, SpanStatusCode } from '@opentelemetry/api';
import { InMemorySpanExporter, ReadableSpan, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { FITracer, ProjectType, register } from '@traceai/fi-core';
import type { TraceEvent, TraceSink } from '@future-agi/omega-core';
import { AppConfig } from '../config/env.config';
import { APP_CONFIG } from '../database/database.module';
import { DatabaseService } from '../database/database.service';

export interface CapturedSpanSummary {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  statusCode: number;
  statusMessage?: string;
  startTimeUnixMs: number;
  endTimeUnixMs: number;
  durationMs: number;
  attributes: Record<string, unknown>;
  events: Array<{ name: string; attributes?: Record<string, unknown> }>;
}

const SENSITIVE_ATTR_KEY = /(secret|password|token|authorization|apikey|api_key|credential)/i;

function sanitizeAttributes(attrs: Record<string, unknown> | undefined): Record<string, string | number | boolean> {
  const clean: Record<string, string | number | boolean> = {};
  if (!attrs) return clean;
  for (const [k, v] of Object.entries(attrs)) {
    if (SENSITIVE_ATTR_KEY.test(k)) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      clean[k] = typeof v === 'string' && v.length > 500 ? `${v.slice(0, 500)}...` : v;
    } else if (v !== undefined && v !== null) {
      const json = JSON.stringify(v);
      clean[k] = json.length > 500 ? `${json.slice(0, 500)}...` : json;
    }
  }
  return clean;
}

function hrTimeToMs(hr: [number, number]): number {
  return hr[0] * 1000 + Math.round(hr[1] / 1_000_000);
}

function serializeSpan(s: ReadableSpan): CapturedSpanSummary {
  const ctx = s.spanContext();
  const startMs = hrTimeToMs(s.startTime);
  const endMs = hrTimeToMs(s.endTime);
  return {
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    parentSpanId: s.parentSpanContext?.spanId,
    name: s.name,
    statusCode: s.status.code,
    statusMessage: s.status.message,
    startTimeUnixMs: startMs,
    endTimeUnixMs: endMs,
    durationMs: Math.max(0, endMs - startMs),
    attributes: { ...s.attributes },
    events: s.events.map((e) => ({ name: e.name, attributes: e.attributes as Record<string, unknown> | undefined })),
  };
}

@Injectable()
export class TraceAiService implements OnModuleInit {
  private readonly logger = new Logger(TraceAiService.name);
  private readonly spanExporter = new InMemorySpanExporter();
  private readonly omegaEventsByTrace = new Map<string, TraceEvent[]>();
  private readonly omegaEventsByOrg = new Map<string, Array<TraceEvent & { orgId: string; runId: string }>>();
  private tracer!: FITracer;
  private remoteExportActive = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: DatabaseService,
  ) {}

  onModuleInit() {
    this.remoteExportActive = Boolean(this.config.fiApiKey && this.config.fiSecretKey);

    try {
      const provider = register({
        projectName: 'manufacturing-recovery-agent',
        projectType: ProjectType.OBSERVE,
        spanProcessors: [new SimpleSpanProcessor(this.spanExporter)],
        setGlobalTracerProvider: true,
      });
      const baseTracer = provider.getTracer('manufacturing-recovery-agent', '1.0.0');
      this.tracer = new FITracer({ tracer: baseTracer });
      this.logger.log(
        `TraceAI FITracer initialized (project=manufacturing-recovery-agent, remoteExport=${this.remoteExportActive})`,
      );
    } catch (err) {
      this.logger.warn(`TraceAI provider registration fallback to global tracer: ${String(err)}`);
      this.tracer = new FITracer({ tracer: otelTrace.getTracer('manufacturing-recovery-agent', '1.0.0') });
    }
  }

  getStatus() {
    return {
      package: '@traceai/fi-core',
      projectName: 'manufacturing-recovery-agent',
      projectType: ProjectType.OBSERVE,
      remoteExportEnabled: this.remoteExportActive,
      remoteEndpoint: this.remoteExportActive ? 'https://api.futureagi.com/tracer/v1/traces' : null,
      note: this.remoteExportActive
        ? 'Future AGI remote tracing active alongside local OpenTelemetry span capture'
        : 'FI_API_KEY / FI_SECRET_KEY not set — capturing live TraceAI / OpenTelemetry spans locally',
      capturedSpanCount: this.spanExporter.getFinishedSpans().length,
    };
  }

  async withSpan<T>(
    name: string,
    attrs: Record<string, unknown>,
    fn: (setAttr: (k: string, v: string | number | boolean) => void) => Promise<T>,
  ): Promise<T> {
    const clean = sanitizeAttributes(attrs);
    return this.tracer.startActiveSpan(name, async (span) => {
      span.setAttributes(clean);
      try {
        const result = await fn((k, v) => {
          if (!SENSITIVE_ATTR_KEY.test(k)) span.setAttribute(k, v);
        });
        span.setStatus({ code: SpanStatusCode.OK });
        return result;
      } catch (err) {
        span.recordException(err instanceof Error ? err : new Error(String(err)));
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: err instanceof Error ? err.message : String(err),
        });
        throw err;
      } finally {
        span.end();
      }
    });
  }

  recordEventSpan(orgId: string, runId: string, event: TraceEvent): void {
    const kind = event.kind;
    const span = this.tracer.startSpan(`omega.${kind}`, {
      attributes: sanitizeAttributes({
        'fi.span.kind': kind.startsWith('tool.') ? 'TOOL' : kind.startsWith('model.') ? 'LLM' : 'AGENT',
        'org.id': orgId,
        'agent.run.id': runId,
        'omega.trace_id': event.traceId,
        'omega.event.kind': kind,
        ...(event.data ?? {}),
      }),
    });
    if (kind.includes('error') || kind.includes('fail')) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: kind });
    } else {
      span.setStatus({ code: SpanStatusCode.OK });
    }
    span.end();
  }

  createOmegaTraceSink(
    orgId: string,
    runId: string,
    extraSink?: TraceSink,
  ): TraceSink & { list(traceId: string): Promise<TraceEvent[]> } {
    const record = async (event: TraceEvent): Promise<void> => {
      const list = this.omegaEventsByTrace.get(event.traceId) ?? [];
      list.push(event);
      this.omegaEventsByTrace.set(event.traceId, list);
      if (this.omegaEventsByTrace.size > 500) {
        const firstKey = this.omegaEventsByTrace.keys().next().value;
        if (firstKey) this.omegaEventsByTrace.delete(firstKey);
      }

      const orgList = this.omegaEventsByOrg.get(orgId) ?? [];
      orgList.push({ ...event, orgId, runId });
      if (orgList.length > 500) orgList.shift();
      this.omegaEventsByOrg.set(orgId, orgList);

      this.recordEventSpan(orgId, runId, event);
      if (extraSink) {
        try {
          await extraSink.record(event);
        } catch {
          // Fail-open secondary trajectory sink
        }
      }
    };

    const list = async (traceId: string): Promise<TraceEvent[]> => {
      return [...(this.omegaEventsByTrace.get(traceId) ?? [])];
    };

    return { record, list };
  }

  async listOrgTraces(orgId: string, limit = 50) {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const spans = this.spanExporter
      .getFinishedSpans()
      .filter((s) => s.attributes['org.id'] === orgId)
      .slice(-safeLimit)
      .reverse()
      .map(serializeSpan);

    const omegaEvents = (this.omegaEventsByOrg.get(orgId) ?? []).slice(-safeLimit).reverse();

    const dbExecutions = await this.db.tenant(
      orgId,
      `SELECT ate.id, ate.run_id, ate.tool_name, ate.idempotency_key, ate.status, ate.duration_ms,
              ate.error_message, ate.created_at, ar.order_number, ar.trace_id
       FROM agent_tool_executions ate
       JOIN agent_runs ar ON ar.organization_id = ate.organization_id AND ar.id = ate.run_id
       ORDER BY ate.created_at DESC
       LIMIT $1`,
      [safeLimit],
    );

    return {
      status: this.getStatus(),
      spans,
      omegaEvents,
      toolExecutions: dbExecutions,
    };
  }
}
