# API Documentation

Base URL (local development): `http://localhost:3000`

All `/organizations/*` endpoints enforce Bearer JWT authentication (`AuthGuard`), active organization membership, RBAC permission verification (`member_permissions(userId, orgId)`), and PostgreSQL transaction-scoped RLS (`SET LOCAL app.org_id`).

---

## 1. Health & Auth

- `GET /health` — Verifies database connectivity (`SELECT 1`), current DB role (`app_api`), `schemaCapabilities` (`hasFinancialLedger`, `hasKnowledgeRegistry`), `modelProvider` configuration summary (secrets redacted), `qdrant` status, `traceAi` tracer status, and `trajectDb` engine/server status.
- `POST /auth/register` — `{ email, password }` -> `{ accessToken, refreshToken }`
- `POST /auth/login` — `{ email, password }` -> `{ accessToken, refreshToken }`
- `POST /auth/refresh` — `{ refreshToken }` -> rotated `{ accessToken, refreshToken }`
- `POST /auth/logout` — `{ refreshToken }` -> revokes refresh token
- `GET /auth/me` — Returns `{ user, organizations }` for the authenticated token

## 2. Organizations, Units, Departments & Demo Seed

- `GET /organizations` — Lists authenticated user's organizations & roles
- `POST /organizations` — `{ legalName, gstin? }` -> `{ id }` (assigns caller as `Owner` with all 14 permissions)
- `GET /organizations/:org/dashboard` (`orders.read`) — Live counts (`active_orders`, `delayed_orders`, `orders_at_risk`, `open_shortages`, `open_quality_issues`, stage completion totals, recent audit log entries)
- `GET/POST /organizations/:org/units` (`workflows.read` / `workflows.manage`)
- `GET/POST /organizations/:org/departments` (`workflows.read` / `workflows.manage`)
- `POST /organizations/:org/demo/seed` (`organizations.manage`) — Idempotently seeds clearly labelled synthetic apparel demo data (9 departments, 9-stage apparel workflow, materials/receipts, `ORD-1042` delayed bottleneck, `ORD-1043` material shortage/missing ETA, `ORD-1044` QC rework hold, `ORD-1045` on-track)

## 3. Workflows (Legacy Phase 1A + Configurable Manufacturing Core)

- Legacy preserved: `GET/POST /organizations/:org/workflows`, `POST /organizations/:org/workflows/:wf/stages`
- `GET/POST /organizations/:org/production-workflows` (`workflows.read` / `workflows.manage`) — Create multi-stage configurable pipelines with departments, SLA hours, required/QC flags
- `POST /organizations/:org/production-workflows/:wf/stages` (`workflows.manage`)
- `PATCH /organizations/:org/production-workflows/:wf/stages/:stageId` (`workflows.manage`)
- `POST /organizations/:org/production-workflows/:wf/stages/reorder` (`workflows.manage`) — `{ stageIds: string[] }` safe deferred swap
- `POST /organizations/:org/production-workflows/:wf/dependencies` (`workflows.manage`) — Cycle-checked stage dependencies
- `DELETE /organizations/:org/production-workflows/:wf/dependencies/:depId` (`workflows.manage`)

## 4. Orders

- `GET /organizations/:org/orders` (`orders.read`) — Query filters: `status`, `search`, `delayedOnly`, `page`, `pageSize`
- `GET /organizations/:org/orders/:orderId` (`orders.read`) — Full bundle (`order`, `items`, `statusHistory`, `materialAllocations`, `batches`, `stageInstances`, `qualityChecks`)
- `POST /organizations/:org/orders` (`orders.manage`)
- `PATCH /organizations/:org/orders/:orderId` (`orders.manage`) — Prevents `ready_for_dispatch` / `dispatched` if required stages are incomplete
- `GET /organizations/:org/orders/:orderId/history` (`orders.read`)

## 5. Inventory & Materials

- `GET /organizations/:org/inventory/stock` (`inventory.read`)
- `POST /organizations/:org/inventory/materials` (`inventory.manage`)
- `GET/POST /organizations/:org/inventory/receipts` (`inventory.read` / `inventory.manage`)
- `GET/POST /organizations/:org/inventory/allocations` (`inventory.read` / `inventory.manage`)
- `GET /organizations/:org/inventory/shortages` (`inventory.read`)

## 6. Production Tracking & Quality Control

- `GET/POST /organizations/:org/production/batches` (`production.read` / `production.manage`)
- `GET /organizations/:org/production/batches/:batchId` (`production.read`)
- `POST /organizations/:org/production/batches/:batchId/advance` (`production.manage`)
- `POST /organizations/:org/production/stages/:stageInstanceId/progress` (`production.manage`) — Supports partial increments, rework/rejection, dependency enforcement, QC gate, and `idempotencyKey`
- `POST /organizations/:org/production/stages/:stageInstanceId/assignments` (`production.manage`)
- `GET /organizations/:org/production/delayed-stages` (`production.read`)
- `GET/POST /organizations/:org/quality-checks` (`quality.read` / `quality.manage`)
- `PATCH /organizations/:org/quality-checks/:checkId/decision` (`quality.manage`)

## 6.5. Financial Ledger & Analytics (`0004_financial_and_knowledge`)

All financial endpoints strictly distinguish **Order Value** (`orders.total_amount`), **Invoiced Revenue** (`invoices`), **Payments Received** (`payment_transactions`), and **Outstanding Balance**. Collected revenue is never inferred from `orders`. If `0004_financial_and_knowledge` is not yet applied, endpoints return `503` (for ledger mutations) or explicit `unavailableMetrics` warnings (`GET /finance/daily-summary`).

- `GET /organizations/:org/finance/invoices` (`finance.read`) — Lists invoices with recorded paid sums & balances
- `POST /organizations/:org/finance/invoices` (`finance.manage`) — `{ orderId?, invoiceNumber, currency?, subtotalAmount, taxAmount?, status?, dueDate?, notes? }`
- `PATCH /organizations/:org/finance/invoices/:invoiceId/cancel` (`finance.manage`) — Cancels an unpaid invoice
- `GET /organizations/:org/finance/payments` (`finance.read`) — Lists payment transactions
- `POST /organizations/:org/finance/payments` (`finance.manage`) — `{ invoiceId, paymentReference, amount, currency?, paymentMethod?, receivedAt?, idempotencyKey?, notes? }` (prevents overpayment and payments on `cancelled`/`void`/`draft` invoices)
- `GET /organizations/:org/finance/daily-summary` (`finance.read`) — `?date=YYYY-MM-DD` (defaults to current `Asia/Kolkata` calendar day)

## 6.6. Qdrant Manufacturing Knowledge / SOP Retrieval (`0004_financial_and_knowledge`)

Requires `QDRANT_URL` and `QDRANT_API_KEY` for vector search; remains safely optional when unconfigured. Every upsert/query enforces strict `organization_id` payload isolation.

- `GET /organizations/:org/knowledge/documents` (`knowledge.read`) — Lists tenant SOP registry records (when `0004` applied)
- `POST /organizations/:org/knowledge/documents` (`knowledge.manage`) — `{ docKey, title, category, version?, sourceType?, content }` (upserts to Postgres + Qdrant Cloud Inference collection)
- `POST /organizations/:org/knowledge/seed-sops` (`knowledge.manage`) — Idempotently ingests the 6 default apparel manufacturing SOPs (`APPAREL_DEFAULT_SOPS`)
- `POST /organizations/:org/knowledge/search` (`knowledge.read`) — `{ query, category?, limit?, scoreThreshold? }` -> `{ configured, results, message? }`

## 7. AI Production Recovery Agent, Conversational Analytics, Approvals, Traces & Evals

- `GET /organizations/:org/agent/status` (`agent.run`) — Safe provider config, Qdrant, TraceAI & schema readiness summary (no secrets)
- `POST /organizations/:org/agent/runs` (`agent.run`) — `{ goal, orderId?, orderNumber?, executionMode?: 'production' | 'simulated_test', conversationHistory?, simulateInterruption?, simulateToolFailure? }`
  - In `production` mode (default), requires `MODEL_API_KEY` (or `OPENAI_API_KEY`) and returns `503 REAL_MODEL_UNCONFIGURED` if absent—never silently falls back to deterministic simulation.
- `GET /organizations/:org/agent/runs` (`agent.run`)
- `GET /organizations/:org/agent/runs/:runId` (`agent.run`) — Full bundle: `run`, `checkpoints`, `toolExecutions`, `approvals`, `durableRecord`, `trajectoryAnalysis`
- `POST /organizations/:org/agent/runs/:runId/resume` (`agent.run`) — `{ note? }`, resumes from persisted checkpoint without duplicating already-succeeded side effects
- `POST /organizations/:org/agent/approvals/:approvalId/decide` (`agent.approve` + tool domain permission) — `{ decision: 'approved' | 'rejected', note?, simulateInterruptionAfterTool? }`
- `GET /organizations/:org/agent/traces` (`agent.run`) — Captured `@traceai/fi-core` OTel spans, Omega events, and persisted `agent_tool_executions`
- `POST /organizations/:org/agent/evals/run` (`agent.run`) — `{ orderNumber?, mode?: 'simulated_test' | 'live_model' }`, runs the 10-scenario Omega `EvalRunner` + recovery evaluation suite (separating simulated fixture runs from live model runs)
- `GET /organizations/:org/agent/trajectories` (`agent.run`) — Lists tenant-scoped PII-scrubbed TrajectDB trajectories + embedded/remote engine status
- `GET /organizations/:org/agent/runs/:runId/trajectory-analysis` (`agent.run`) — Returns step-level TrajectDB failure analysis (`verdict`, `exactFailedStepIndex`, `likelyCause`, hash-chain `integrity`, counterfactual fork)
- `POST /organizations/:org/agent/trajectdb/benchmark` (`agent.run`) — Executes the 8-scenario labelled FP/FN failure analysis benchmark (`TP`, `TN`, `FP`, `FN`, PII redaction, tenant isolation)

## 8. Audit Logs

- `GET /organizations/:org/audit-logs` (`audit.read`) — `?limit=&offset=`
