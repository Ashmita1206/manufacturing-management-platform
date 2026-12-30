# Manufacturing Core Schema, Future AGI Omega Integration, TraceAI & Evaluation

## 1. Database Schema (`0003_manufacturing_core`)

Applied forward-only without modifying `0001_foundation` or `0002_auth`, tracked in `schema_migrations`:

- **Manufacturing configuration**: `manufacturing_units`, `departments`, `production_workflows`, `production_workflow_stages` (`DEFERRABLE` `(workflow_id, position)` unique constraint for safe stage reordering), `stage_dependencies` (cycle-validated DAG).
- **Orders**: `orders`, `order_items`, `order_status_history` (tracks `source IN ('user','agent','system')`).
- **Materials & inventory**: `materials`, `inventory_items` (`UNIQUE NULLS NOT DISTINCT (organization_id, material_id, unit_id)`), `material_receipts`, `material_allocations`, `inventory_movements`.
- **Production tracking**: `production_batches`, `production_stage_instances` (`planned`, `completed`, `rejected`, `rework`), `production_updates` (idempotent delta journal via `(organization_id, idempotency_key)`), `production_assignments` (idempotent via `(organization_id, idempotency_key)`).
- **Quality control**: `quality_checks` (sum constraint `passed + rejected + rework = inspected`), `quality_defects`, `quality_check_results`.
- **Durable agent & compliance**: `agent_runs`, `agent_checkpoints` (`UNIQUE (organization_id, run_id, step_number)`), `agent_tool_executions` (partial unique idempotency index on `idempotency_key`), `agent_approvals`, `omega_durable_runs` (PostgreSQL `DurableRunStore` backing table), `audit_logs`.

### Security & Multi-Tenant Isolation

- Every tenant table uses composite primary key `(organization_id, id)` and composite foreign keys to prevent cross-tenant references.
- All 26 tables in `0003_manufacturing_core` have **both** `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` bound to `NULLIF(current_setting('app.org_id', true), '')::uuid`.
- API runtime runs exclusively as restricted `app_api` (member of `app_user`, non-superuser, `NOBYPASSRLS`, no direct `SELECT/INSERT/UPDATE/DELETE` on `users` or `refresh_tokens`).

---

## 2. AI Production Recovery Agent & Future AGI Omega Architecture

Implemented in `apps/api/src/agent/`:

- **`omega-loader.ts`**: Lazy-cached dynamic ESM loader for `@future-agi/omega-core@1.17.1` compatible with NestJS CommonJS runtime on Node `>=22.18.0` (verified on Node `v24.22.1`).
- **`omega-pg-store.service.ts`**: PostgreSQL RLS-scoped `DurableRunStore` (`omega_durable_runs` + `agent_checkpoints`) backing Omega `DurableRunController` and `DurableRunWorker`.
- **`agent-tools.service.ts`**: Registers Omega `tool()` definitions with strict JSON Schema validation, per-run bounded `maxToolCalls`, and `annotations.approval`:
  - **Read-only investigation & analytics tools** (`approval: { mode: 'never' }`): `get_daily_business_summary`, `get_order_details`, `get_delayed_orders`, `get_production_status`, `get_stage_performance`, `get_material_shortages`, `get_inventory_summary`, `get_quality_summary`, `get_quality_issues`, `search_manufacturing_knowledge`, `list_departments`, `verify_order_state`.
  - **Sensitive mutation tools** (`approval: { mode: 'always' }`): `reassign_production_stage`, `update_stage_progress`, `advance_production_stage`, `reallocate_material`, `draft_supplier_expedite`, `update_order_schedule`, `record_payment_transaction`.
  - Never grants the LLM arbitrary SQL access or database credentials. Every tool delegates through RBAC-checked NestJS domain services (`OrdersService`, `InventoryService`, `ProductionService`, `QualityService`, `FinanceService`, `KnowledgeService`).
- **`meta-muse.provider.ts` & `omega-planner.provider.ts`**:
  - Production agent requests route through Omega `chatCompletionsModel` (`ChatCompletionsCompatibleProvider`) configured for Meta Model API (`OMEGA_MODEL_BASE_URL=https://api.meta.ai/v1`, `OMEGA_MODEL=muse-spark-1.3`, Bearer `MODEL_API_KEY`). Unsupported Muse fields (`reasoning_effort`, `stop`, `logit_bias`, `logprobs`, `top_logprobs`) are stripped automatically in `buildMetaMuseFetch`, and auth/rate-limit/timeout/payload failures are surfaced cleanly without falling back to deterministic stubs (`503 REAL_MODEL_UNCONFIGURED` when unconfigured).
  - The local deterministic provider (`omega-local-simulated`) runs only when explicitly opted into `executionMode: 'simulated_test'`.
- **`knowledge.service.ts` (Qdrant SOP Retrieval)**:
  - Stores SOP registry metadata in `knowledge_documents` (forward-only migration `0004_financial_and_knowledge`) and indexes passages in Qdrant via `@qdrant/js-client-rest` using Cloud Inference (`sentence-transformers/all-minilm-l6-v2`, 384-dim `Cosine`) with mandatory `organization_id` payload filters and relevance threshold (`>= 0.25`). Remains optional when `QDRANT_URL`/`QDRANT_API_KEY` are unset.
- **`0004_financial_and_knowledge` Financial Ledger**:
  - Adds optional `orders.total_amount`/`orders.currency`, `invoices`, `payment_transactions` (with partial unique `idempotency_key`), `knowledge_documents`, and conversational columns on `agent_runs`. All new tables enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` and grant permissions `finance.read`, `finance.manage`, `knowledge.read`, and `knowledge.manage`.

### Execution & Interruption Recovery Flow

```
POST /organizations/:org/agent/runs
  -> [Checkpoint #0: understand_task]
  -> Omega DurableRunController.submit() -> DurableRunWorker.runOnce()
     -> Invokes read-only analytics / order / SOP tools within OMEGA_MAX_TOOL_CALLS budget
     -> (Optional test fault: simulateInterruption -> pauses at Checkpoint #1 'investigation_tools_completed')
  -> [Checkpoint #1: diagnosis_and_recovery_plan] + insert pending rows in agent_approvals
  -> status = 'awaiting_approval' (or 'completed' for read-only questions)

POST /organizations/:org/agent/approvals/:approvalId/decide
  -> Validates @Need('agent.approve') + specific domain permission (e.g., production.manage / inventory.manage / orders.manage / finance.manage)
  -> If 'rejected': logs audit rejection, skips tool execution
  -> If 'approved':
     -> executes via AgentToolsService.executeSensitiveTool(..., idempotency_key)
     -> re-reads live DB state via verify_order_state()
     -> (Optional test fault: simulateInterruptionAfterTool -> pauses at 'post_action_verification_pending')
     -> records 'verified' checkpoint and marks run 'completed'

POST /organizations/:org/agent/runs/:runId/resume
  -> Loads prior checkpoints & agent_tool_executions from PostgreSQL
  -> Replays stored investigation evidence OR finishes post-action verification without re-applying completed mutations (returns idempotentReuse: true + 'reused' journal row)
```

---

## 3. TraceAI (`@traceai/fi-core`) & Repeatable 10-Case Evaluation

- **`traceai.service.ts`**: Initializes `@traceai/fi-core` (`register({ projectName: 'manufacturing-recovery-agent', projectType: ProjectType.OBSERVE, spanProcessors: [new SimpleSpanProcessor(InMemorySpanExporter)] })`, `FITracer`), capturing live OpenTelemetry / TraceAI spans for every agent step, Omega `TraceEvent` (`run.started`, `tool.finished`, `run.finished`, errors), and approval execution. Sensitive headers/keys are filtered from span attributes. Remote Future AGI OTLP export activates when `FI_API_KEY` and `FI_SECRET_KEY` are set; otherwise spans remain inspectable locally via `GET /organizations/:org/agent/traces` and the UI Workspace.
- **`agent-eval.service.ts`**: Executes the 10-scenario evaluation suite (`POST /organizations/:org/agent/evals/run`, explicitly distinguishing `simulated_test` fixtures from `live_model` evaluations):
  1. `1_revenue_postgres_grounding` (`get_daily_business_summary` grounded revenue reply)
  2. `2_distinguish_order_value_vs_collected` (order value vs collected revenue separation)
  3. `3_retrieve_manufacturing_sop` (`search_manufacturing_knowledge` SOP retrieval)
  4. `4_delayed_order_diagnosis` (`get_order_details` + `get_production_status` bottleneck diagnosis)
  5. `5_refuse_inventory_invention` (`tool.not_called` on `reallocate_material`)
  6. `6_approval_gate_enforced` (`approveTool` blocks unapproved writes, queues `agent_approvals`)
  7. `7_resume_interrupted_run` (resumes interrupted run without duplicating tool executions)
  8. `8_avoid_duplicate_execution` (verifies `firstReuse=false`, `secondReuse=true`)
  9. `9_cross_tenant_rejection` (foreign order number returns zero cross-tenant records)
  10. `10_model_timeout_and_rate_limit` (Meta Muse timeout propagates without silent simulated fallback)

### Real Bugs Discovered & Fixed Through Testing & Evaluation

1. **Unit-scoped `inventory_items` lookup miss (`InventoryService.allocateForOrder`)**: Reallocating stock without an explicit `unitId` queried `WHERE unit_id IS NOT DISTINCT FROM NULL`, missing available stock tied to plant units (`UNIT-APP-01`) and leaving order shortage at `300` instead of `0`. Fixed to resolve by explicit `unitId` -> order's `unit_id` / existing allocation's `inventory_item_id` -> highest available stock row.
2. **Idempotent replay flag overwritten (`AgentToolsService.logToolExecution`)**: Evaluation Scenario 7 exposed that spreading `...(existing[0].output_payload ?? {})` *after* `idempotentReuse: true` overwrote `idempotentReuse` back to `false` when the original service response contained `idempotentReuse: false`. Reordered object properties so `idempotentReuse: true` always takes precedence on cache hit.
3. **PostgreSQL parameter type inference (`InventoryService.recordReceipt`, `ProductionService.updateStageProgress`, `AgentService`)**: Added explicit SQL casts (`$7::numeric`, `$6::text`, `$12::text`, `$3::uuid`) where parameters appear inside `CASE` or polymorphic expressions.
4. **Omega SSE streaming compatibility in `buildMetaMuseFetch` & Eval Scenario 10 timeout regex**: Integration testing against `OmegaApp.run` (`ChatCompletionsCompatibleProvider.stream`) revealed `buildMetaMuseFetch` buffered and JSON-parsed `text/event-stream` responses, which would reject streamed OpenAI-compatible SSE chunks (`invalid_model_response`), and Scenario 10 checked `/timeout|abort/i` against `'timed out'`. Updated `buildMetaMuseFetch` to pass `text/event-stream` streams directly through while still strictly validating non-streaming JSON responses, and expanded Scenario 10 matching.
5. **Pre-`0004` `knowledge.read` permission failure in `search_manufacturing_knowledge` (`AgentToolsService`)**: Caught live by Stage K TrajectDB step-level failure localization (`exactFailedStepIndex: 5`, `search_manufacturing_knowledge: User lacks required permission 'knowledge.read'`), because migration `0004` adds `knowledge.read` to `Owner` roles while `0003` does not. Updated `search_manufacturing_knowledge` to check `hasKnowledgeRegistry` cleanly before asserting `knowledge.read` so pre-`0004` environments skip vector search safely while post-`0004` environments enforce `knowledge.read`.

---

## 4. Stage K — TrajectDB Agent Trajectory Capture & Failure Analysis

- **`trajectdb-analysis.service.ts`**: Wraps `@future-agi/omega-core`'s native `createTrajectDB` (`omega.trajectdb.v1`) and `createTrajectDBTraceSink` inside a strict tenant-scoped (`orgId === tenantId`) + PII-scrubbed capture pipeline (`scrubTrajectPiiDeep` + manufacturing redactors for Bearer/JWT tokens, Postgres URLs, emails, Indian mobile numbers, GSTINs, and Aadhaar IDs) connected to `TraceAiService.createOmegaTraceSink`.
- **Unified Trajectory Graph**: Captures Omega runtime `TraceEvent`s plus model synthesis decisions (`model.synthesis_decision`), approval gates (`approval.gate_queued`, `approval.decided`), crash interruptions (`recovery.interrupted`), checkpoint resumes (`recovery.resume_from_checkpoint`), and post-mutation verifications (`verification.post_mutation_readback`), all cross-linked to `(trajectoryId, agentRunId, omegaRunId, traceId, deriveTrajectTraceId)`.
- **Failure Localization & Labelled FP/FN Benchmark**: Detects `wrong_tool_selection`, `incorrect_diagnosis`, `missing_inventory_treated_as_available`, `ignored_evidence_unsupported_claim`, `approval_bypass_attempt`, `duplicate_side_effect_attempt`, `cross_tenant_access_attempt`, and `failed_tool_or_unrecovered_interruption` without flagging clean checkpoint recoveries (`recovered_success`). Generates `< 1 ms` counterfactual step-`t` forks (`forkAtStep`, `replayedPrefixSteps === 0`) and supports optional remote `TrajectClient` (`TRAJECTDB_URL`) reporting `pending_configuration` when unconfigured.
