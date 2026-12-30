# LoomPulse Ops — AI-Powered Manufacturing Management Platform

An AI-native manufacturing operations platform for configurable factory workflows (with an end-to-end **apparel manufacturing** pipeline) powered by **Future AGI Omega** (`@future-agi/omega-core`), **TraceAI** (`@traceai/fi-core`), and **PostgreSQL 16 Row-Level Security**.

## 1. What Problem It Solves

Apparel factories run multi-stage production lines (`Order Received -> Raw Material Arrival -> Cutting -> Stitching -> Overlocking -> Thread Cutting -> Pressing -> Packing -> Dispatch`). When a high-priority order falls behind, planners manually inspect disconnected inventory balances, PO arrival sheets, QC rework logs, and stitching line assignments—often committing to unrealistic dispatch dates or double-allocating unavailable materials.

## 2. Why the AI Production Recovery Agent Is Useful

Instead of functioning as a stateless FAQ bot, the **AI Production Recovery Agent**:
- Queries live PostgreSQL-backed REST/service tools (`get_order_details`, `get_production_status`, `get_material_shortages`, `get_quality_issues`, `list_departments`)—never arbitrary SQL.
- Separates **verified DB evidence**, **missing/unverified fields** (e.g., unset supplier ETAs), and **agent recommendations**.
- Refuses to fabricate inventory or mark incomplete orders as dispatched.
- Produces an actionable recovery plan and queues **sensitive mutations** (`reassign_production_stage`, `reallocate_material`, `update_order_schedule`, `draft_supplier_expedite`) behind explicit manager approval in `agent_approvals`.
- Executes approved actions idempotently and verifies resulting DB state via `verify_order_state`.

## 3. How the System Works

1. **Multi-tenant RBAC + RLS**: Every authenticated request runs in a PostgreSQL transaction scoped by `SET LOCAL app.org_id` as the restricted `app_api` role (`NOBYPASSRLS`, non-superuser).
2. **Omega Durable Execution**: Agent runs execute through `@future-agi/omega-core` (`createOmega`, `DurableRunController`, `DurableRunWorker`) backed by PostgreSQL (`omega_durable_runs` + `agent_checkpoints`).
3. **Human-in-the-Loop Approval Gate**: Omega's `approveTool` blocks unapproved direct writes during planning; approved actions validate both `agent.approve` and domain permissions (`production.manage`, `inventory.manage`, `orders.manage`) before mutation.
4. **TraceAI + Evaluation**: `@traceai/fi-core` (`FITracer`, `register`, `SimpleSpanProcessor`) captures structured spans across agent lifecycle steps, tool calls, and errors, paired with an 8-scenario Omega `EvalRunner` benchmark.

## 4. Architecture & Tech Stack

- **Backend API**: NestJS 12, TypeScript 5.9, Node.js `>=22.18.0`, PostgreSQL `pg` pool (`apps/api/src/`)
  - Modules: `config`, `database`, `auth`, `organizations`, `workflows`, `orders`, `inventory`, `production`, `quality`, `finance`, `knowledge`, `audit`, `agent`
- **AI, Vector Knowledge & Observability**: `@future-agi/omega-core@^1.17.1` (`chatCompletionsModel` -> Meta Model API `https://api.meta.ai/v1`, `muse-spark-1.3`), `@qdrant/js-client-rest@^1.21.0` (`sentence-transformers/all-minilm-l6-v2`), `@traceai/fi-core@^1.4.2`, `@opentelemetry/api`, `@opentelemetry/sdk-trace-base`
- **Database**: PostgreSQL 16 (`0001_foundation`, `0002_auth`, `0003_manufacturing_core`, and forward-only `0004_financial_and_knowledge`, tracked in `schema_migrations`)
- **Frontend Web App**: React 19, TypeScript, Vite (`apps/web/src/`)
  - Views: Dashboard, Orders, Production, Inventory, Conversational AI Agent Workspace, Audit History

Architecture, schema, API, and security details:
- [`docs/API.md`](docs/API.md)
- [`docs/architecture/SCHEMA_AND_AGENT.md`](docs/architecture/SCHEMA_AND_AGENT.md)
- [`docs/architecture/DECISIONS.md`](docs/architecture/DECISIONS.md)

---

## 5. Environment Variable Reference

Configure `apps/api/.env` locally (never commit `.env`):

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | Yes | — | `postgres://app_api:<password>@localhost:5433/manufacturing_db` |
| `JWT_SECRET` | Yes | — | Cryptographic secret (≥32 non-whitespace chars) |
| `PORT` | No | `3000` | NestJS API listen port |
| `RATE_LIMIT` | No | `30` | Requests per 60s window (`ThrottlerGuard`) |
| `DB_POOL_MAX` | No | `20` | PostgreSQL pool size |
| `CORS_ORIGIN` | No | `http://localhost:5173` | Allowed frontend origins (comma-separated) |
| `MODEL_API_KEY` | Yes *(prod agent)* | *(unset)* | Bearer key for Meta Model API (`OMEGA_MODEL_API_KEY` alias supported). Production runs fail explicitly (`503 REAL_MODEL_UNCONFIGURED`) if unset. |
| `OMEGA_MODEL` | No | `muse-spark-1.3` | Model name sent to the configured OpenAI-compatible provider |
| `OMEGA_MODEL_BASE_URL` | No | `https://api.meta.ai/v1` | Base URL for Omega `chatCompletionsModel` provider |
| `OMEGA_MODEL_TIMEOUT_MS` | No | `25000` | Per-request timeout (ms) for model API calls (max `120000`) |
| `OMEGA_MAX_TOOL_CALLS` | No | `8` | Bounded per-run tool call limit (1–25) |
| `OPENAI_API_KEY` | No | *(unset)* | Optional fallback live provider key only when `MODEL_API_KEY` is unset |
| `QDRANT_URL` | No | *(unset)* | Optional Qdrant Cloud cluster URL for SOP retrieval (`@qdrant/js-client-rest`) |
| `QDRANT_API_KEY` | No | *(unset)* | Optional Qdrant API key paired with `QDRANT_URL` |
| `QDRANT_COLLECTION` | No | `manufacturing_sops_v1` | Qdrant collection storing 384-dim `Cosine` SOP vectors |
| `QDRANT_INFERENCE_MODEL` | No | `sentence-transformers/all-minilm-l6-v2` | Qdrant Cloud Inference model used when `QDRANT_URL` is configured |
| `FI_API_KEY` / `FI_SECRET_KEY` | No | *(unset)* | Enables remote Future AGI trace egress; omits -> local TraceAI OTel span capture |
| `TRAJECTDB_URL` / `OMEGA_TRAJECTDB_URL` | No | *(unset)* | Optional remote `future-agi/trajectdb` server URL (`TrajectClient` ATQL & span sync); embedded `TrajectDB` engine runs automatically via `@future-agi/omega-core` |
| `TRAJECTDB_API_KEY` | No | *(unset)* | Optional Bearer key paired with `TRAJECTDB_URL` |

### Financial Metric Integrity

Conversational analytics (`Asia/Kolkata` calendar day) strictly separates:
1. **Order Value**: Sum of `orders.total_amount` where priced (orders without `total_amount` are explicitly reported as missing pricing).
2. **Invoiced Revenue**: Sum of `invoices.total_amount` where `status IN ('issued', 'partially_paid', 'paid')` (excludes `draft` and `cancelled`).
3. **Payments Received**: Sum of completed `payment_transactions.amount` against active invoices—never inferred from `orders`.
4. **Outstanding Balance**: `totalActiveInvoicedAmount - totalCollectedRevenueAllTime`.

Demo seeding never fabricates payment transactions.

---

## 6. How to Run Locally

### Prerequisites
- Node.js `>=22.18.0` (verified on `v24.22.1`)
- Docker Desktop running dedicated `manufacturing-postgres` container on port `5433`

### Start the Backend API

```powershell
cd apps/api
npm install
npm run build
# Migrations require admin privileges via DATABASE_ADMIN_URL (never store admin creds in apps/api/.env):
# $env:DATABASE_ADMIN_URL='postgres://manufacturing_admin:<admin-password>@localhost:5433/manufacturing_db'; npm run migrate
npm start
```

Verify health on `http://localhost:3000/health`.

### Start the Frontend Web App

```powershell
cd apps/web
npm install
npm run dev
```

Open `http://localhost:5173`, register an account, create an organization, and click **Load Synthetic Demo Data** (or run the CLI seed below).

---

## 7. How to Seed Synthetic Demo Data

All demo records are clearly labelled synthetic demonstration data and inserted idempotently:

```powershell
cd apps/api
npm run seed
```

Optional target account flags: `node --env-file-if-exists=.env scripts/seed.js --email <email> --password <password>`.

Seeded synthetic scenario (`ThreadCraft Apparel Pvt Ltd (Demo)`):
- 1 manufacturing unit + 9 departments (`Stitching Line A` 220/day, `Stitching Line B` 350/day, etc.)
- Configurable 9-stage apparel workflow with finish-to-start dependencies & QC gates
- `ORD-1042`: Primary delayed order (Stitching bottleneck `665` pcs pending + `300m` cotton shortage with `420m` unreserved stock + `25` pcs rework)
- `ORD-1043`: Material shortage with `0` stock and missing supplier ETA on zipper receipt `PO-ZIP-4410`
- `ORD-1044`: Quality rework hold (`OVER-TENSION`, `60` pcs)
- `ORD-1045`: On-track order

---

## 8. How to Run Tests

### Backend Typecheck, Build & Suites

```powershell
cd apps/api
npm run typecheck
npm run build
node --env-file-if-exists=.env --test --test-concurrency=1 test/manufacturing.test.js test/agent.test.js test/phase2_meta_qdrant_finance.test.js test/stagek_trajectdb.test.js test/stagel_e2e_demo.test.js
```

To run the baseline Phase 1A test suite (`test/api.test.js`), start the API temporarily on port `3000` with `RATE_LIMIT=1000` and execute `node --env-file-if-exists=.env --test test/api.test.js`.

### Frontend Typecheck, Tests & Build

```powershell
cd apps/web
npm run typecheck
npm test
npm run build
```

---

## 9. How to Run the Stage L Apparel Recovery Demo Locally

1. Start PostgreSQL (`manufacturing-postgres` on port `5433`), start the API (`cd apps/api; npm start`), and start the web app (`cd apps/web; npm run dev`).
2. Open `http://localhost:5173`, switch to **Create Account** (register an email + password), and create an organization (e.g., `ThreadCraft Apparel Demo`).
3. On the Dashboard, click **Load Synthetic Demo Data** (or run `npm run seed` in `apps/api`). Confirm `ORD-1042` appears as `delayed` with a `Stitching` bottleneck and `MAT-COT-240` shortage (`300.00`).
4. Open **AI Agent Workspace**:
   - Inspect top capability badges (`Model`, `Qdrant SOPs`, `Finance Ledger`, `TrajectDB`).
   - *(Required only when `MODEL_API_KEY` is unset)* Toggle **Explicit Simulated Mode (Not a real LLM)** explicitly. Production mode rejects unconfigured keys cleanly (`503 REAL_MODEL_UNCONFIGURED`).
   - Optionally check **Simulate checkpoint interrupt** or **Simulate post-tool crash**, enter `"Order ORD-1042 is delayed. Investigate inventory, stitching bottleneck, and propose a recovery plan."`, and click **Run Simulated Agent** (or **Ask Live Agent** when `MODEL_API_KEY` is configured).
5. If interrupted, click **Resume from Last Checkpoint** (`POST /organizations/:org/agent/runs/:runId/resume`) and verify tool counts do not duplicate.
6. Review proposed actions, verified DB evidence, and explicit missing/unavailable fields, then click **Approve & Execute** or **Reject** (`agent_approvals`). Confirm **Post-Execution PostgreSQL Verification Passed** re-reads live DB state.
7. **TrajectDB Failure Analysis & TraceAI**:
   - To observe exact failed-step localization, select `get_material_shortages` in **Fail tool**, submit a prompt, and inspect **TrajectDB Trajectory & Failure Analysis** (`Exact Failed Step`, `Likely Cause`, counterfactual fork with `replayedPrefixSteps=0`, and redacted PII count).
   - Click **Run 10-Case Eval (Simulated Fixture)** (`POST /organizations/:org/agent/evals/run`) and **Run TrajectDB 8-Case Analysis** (`POST /organizations/:org/agent/trajectdb/benchmark`) to inspect confusion-matrix metrics and TraceAI OTel spans (`GET /organizations/:org/agent/traces`).

## 10. Pre-Migration (`0003`) vs. Post-Migration (`0004`) Capabilities & External Credentials

| Component | Current Status on `0003` Schema (Default) | Requires External Credentials / Admin Approval |
|---|---|---|
| Core Auth, RBAC, Workflows, Orders, Inventory, Production, QC, Audit | **Active live** against PostgreSQL 16 (`app_api` + RLS) | No (only `DATABASE_URL` + `JWT_SECRET`) |
| Omega Durable Agent, Checkpoint Resume, Idempotent Approvals & Recovery | **Active live** (`simulated_test` explicit local mode) | Live LLM reasoning requires `MODEL_API_KEY` (`muse-spark-1.3` / `https://api.meta.ai/v1`) or `OPENAI_API_KEY`; without it, `executionMode: "production"` returns `503 REAL_MODEL_UNCONFIGURED` |
| TraceAI OpenTelemetry Capture | **Active live** (local `InMemorySpanExporter`) | Remote Future AGI OTLP egress requires `FI_API_KEY` + `FI_SECRET_KEY` |
| TrajectDB Trajectory & Failure Analysis (`omega.trajectdb.v1`) | **Active live** (embedded `TrajectDB` + PII redaction) | Remote `future-agi/trajectdb` server sync (`TrajectClient` ATQL) requires `TRAJECTDB_URL` + `TRAJECTDB_API_KEY` |
| Qdrant Manufacturing SOP Vector Retrieval | **Optional / Disabled cleanly** (`results: []`) | Requires `QDRANT_URL` + `QDRANT_API_KEY` (plus `0004` migration for persistent `knowledge_documents` registry & `knowledge.*` Owner permissions) |
| Normalized Invoice & Payment Ledger (`0004_financial_and_knowledge`) | **Pending approval & admin migration** (`hasFinancialLedger: false`; finance endpoints reject with `403`/`503` without inventing revenue) | Requires DBA approval + transient `DATABASE_ADMIN_URL` (`npm run migrate` in `apps/api`) |
