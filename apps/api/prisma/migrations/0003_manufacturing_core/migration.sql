BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  checksum text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- Manufacturing configuration
CREATE TABLE manufacturing_units (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  code text NOT NULL,
  location text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, code)
);

CREATE TABLE departments (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  unit_id uuid,
  name text NOT NULL,
  code text NOT NULL,
  daily_capacity_units int NOT NULL DEFAULT 100 CHECK (daily_capacity_units > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, code),
  FOREIGN KEY (organization_id, unit_id) REFERENCES manufacturing_units(organization_id, id)
);

CREATE TABLE production_workflows (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  industry text NOT NULL DEFAULT 'apparel',
  description text,
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, name)
);

CREATE TABLE production_workflow_stages (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL,
  department_id uuid,
  name text NOT NULL,
  code text NOT NULL,
  position int NOT NULL CHECK (position > 0),
  required boolean NOT NULL DEFAULT true,
  needs_qc boolean NOT NULL DEFAULT false,
  sla_hours int NOT NULL DEFAULT 24 CHECK (sla_hours > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, workflow_id, id),
  UNIQUE (workflow_id, position) DEFERRABLE,
  UNIQUE (workflow_id, code),
  FOREIGN KEY (organization_id, workflow_id) REFERENCES production_workflows(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, department_id) REFERENCES departments(organization_id, id)
);

CREATE TABLE stage_dependencies (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL,
  stage_id uuid NOT NULL,
  depends_on_stage_id uuid NOT NULL,
  dependency_type text NOT NULL DEFAULT 'finish_to_start' CHECK (dependency_type IN ('finish_to_start', 'qc_gate')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (workflow_id, stage_id, depends_on_stage_id),
  CHECK (stage_id <> depends_on_stage_id),
  FOREIGN KEY (organization_id, workflow_id) REFERENCES production_workflows(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, workflow_id, stage_id) REFERENCES production_workflow_stages(organization_id, workflow_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, workflow_id, depends_on_stage_id) REFERENCES production_workflow_stages(organization_id, workflow_id, id) ON DELETE CASCADE
);

-- Orders
CREATE TABLE orders (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_number text NOT NULL,
  buyer_name text NOT NULL,
  buyer_reference text,
  order_date date NOT NULL DEFAULT CURRENT_DATE,
  expected_delivery_date date,
  product_description text NOT NULL,
  quantity int NOT NULL CHECK (quantity > 0),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status text NOT NULL DEFAULT 'received' CHECK (
    status IN ('received', 'material_pending', 'in_production', 'qc_hold', 'ready_for_dispatch', 'dispatched', 'delayed', 'cancelled')
  ),
  workflow_id uuid,
  unit_id uuid,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, order_number),
  FOREIGN KEY (organization_id, workflow_id) REFERENCES production_workflows(organization_id, id),
  FOREIGN KEY (organization_id, unit_id) REFERENCES manufacturing_units(organization_id, id)
);

CREATE TABLE order_items (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  sku text NOT NULL,
  style_name text NOT NULL,
  size text,
  color text,
  quantity int NOT NULL CHECK (quantity > 0),
  unit_of_measurement text NOT NULL DEFAULT 'pcs',
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, order_id) REFERENCES orders(organization_id, id) ON DELETE CASCADE
);

CREATE TABLE order_status_history (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  previous_status text,
  new_status text NOT NULL,
  changed_by_user_id uuid REFERENCES users(id),
  reason text,
  source text NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'agent', 'system')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, order_id) REFERENCES orders(organization_id, id) ON DELETE CASCADE
);

-- Materials and inventory
CREATE TABLE materials (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  sku text NOT NULL,
  name text NOT NULL,
  category text NOT NULL DEFAULT 'raw_material',
  unit_of_measurement text NOT NULL DEFAULT 'meters',
  reorder_level numeric(12, 2) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  default_supplier_name text,
  default_supplier_contact text,
  lead_time_days int CHECK (lead_time_days IS NULL OR lead_time_days >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, sku)
);

CREATE TABLE inventory_items (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  material_id uuid NOT NULL,
  unit_id uuid,
  available_quantity numeric(12, 2) NOT NULL DEFAULT 0 CHECK (available_quantity >= 0),
  reserved_quantity numeric(12, 2) NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0),
  reorder_level numeric(12, 2) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE NULLS NOT DISTINCT (organization_id, material_id, unit_id),
  FOREIGN KEY (organization_id, material_id) REFERENCES materials(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, unit_id) REFERENCES manufacturing_units(organization_id, id)
);

CREATE TABLE material_receipts (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  material_id uuid NOT NULL,
  unit_id uuid,
  receipt_number text NOT NULL,
  supplier_reference text,
  expected_quantity numeric(12, 2) NOT NULL CHECK (expected_quantity >= 0),
  received_quantity numeric(12, 2) NOT NULL DEFAULT 0 CHECK (received_quantity >= 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'partial', 'received', 'delayed', 'cancelled')),
  expected_date date,
  received_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, receipt_number),
  FOREIGN KEY (organization_id, material_id) REFERENCES materials(organization_id, id),
  FOREIGN KEY (organization_id, unit_id) REFERENCES manufacturing_units(organization_id, id)
);

CREATE TABLE material_allocations (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  material_id uuid NOT NULL,
  inventory_item_id uuid,
  required_quantity numeric(12, 2) NOT NULL CHECK (required_quantity > 0),
  reserved_quantity numeric(12, 2) NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0),
  consumed_quantity numeric(12, 2) NOT NULL DEFAULT 0 CHECK (consumed_quantity >= 0),
  shortage_quantity numeric(12, 2) NOT NULL DEFAULT 0 CHECK (shortage_quantity >= 0),
  status text NOT NULL DEFAULT 'shortage' CHECK (status IN ('shortage', 'partial', 'allocated', 'consumed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, order_id, material_id),
  FOREIGN KEY (organization_id, order_id) REFERENCES orders(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, material_id) REFERENCES materials(organization_id, id),
  FOREIGN KEY (organization_id, inventory_item_id) REFERENCES inventory_items(organization_id, id)
);

CREATE TABLE inventory_movements (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  material_id uuid NOT NULL,
  inventory_item_id uuid NOT NULL,
  order_id uuid,
  receipt_id uuid,
  movement_type text NOT NULL CHECK (movement_type IN ('receipt', 'reserve', 'release', 'consume', 'adjustment')),
  quantity_delta numeric(12, 2) NOT NULL,
  reference_note text,
  created_by_user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, material_id) REFERENCES materials(organization_id, id),
  FOREIGN KEY (organization_id, inventory_item_id) REFERENCES inventory_items(organization_id, id),
  FOREIGN KEY (organization_id, order_id) REFERENCES orders(organization_id, id),
  FOREIGN KEY (organization_id, receipt_id) REFERENCES material_receipts(organization_id, id)
);

-- Production tracking
CREATE TABLE production_batches (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  unit_id uuid,
  batch_number text NOT NULL,
  planned_quantity int NOT NULL CHECK (planned_quantity > 0),
  completed_quantity int NOT NULL DEFAULT 0 CHECK (completed_quantity >= 0),
  rejected_quantity int NOT NULL DEFAULT 0 CHECK (rejected_quantity >= 0),
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'in_progress', 'delayed', 'qc_hold', 'completed', 'cancelled')),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, batch_number),
  FOREIGN KEY (organization_id, order_id) REFERENCES orders(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, workflow_id) REFERENCES production_workflows(organization_id, id),
  FOREIGN KEY (organization_id, unit_id) REFERENCES manufacturing_units(organization_id, id)
);

CREATE TABLE production_stage_instances (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL,
  workflow_stage_id uuid NOT NULL,
  department_id uuid,
  stage_name text NOT NULL,
  position int NOT NULL CHECK (position > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'in_progress', 'paused', 'delayed', 'rework', 'completed', 'skipped')
  ),
  planned_quantity int NOT NULL CHECK (planned_quantity >= 0),
  completed_quantity int NOT NULL DEFAULT 0 CHECK (completed_quantity >= 0),
  rejected_quantity int NOT NULL DEFAULT 0 CHECK (rejected_quantity >= 0),
  rework_quantity int NOT NULL DEFAULT 0 CHECK (rework_quantity >= 0),
  planned_start_at timestamptz,
  planned_end_at timestamptz,
  actual_start_at timestamptz,
  actual_end_at timestamptz,
  delay_reason text,
  stage_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, batch_id, workflow_stage_id),
  FOREIGN KEY (organization_id, batch_id) REFERENCES production_batches(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, workflow_stage_id) REFERENCES production_workflow_stages(organization_id, id),
  FOREIGN KEY (organization_id, department_id) REFERENCES departments(organization_id, id)
);

CREATE TABLE production_updates (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL,
  stage_instance_id uuid NOT NULL,
  recorded_by_user_id uuid REFERENCES users(id),
  completed_delta int NOT NULL DEFAULT 0 CHECK (completed_delta >= 0),
  rejected_delta int NOT NULL DEFAULT 0 CHECK (rejected_delta >= 0),
  rework_delta int NOT NULL DEFAULT 0 CHECK (rework_delta >= 0),
  status_after text NOT NULL,
  delay_reason text,
  notes text,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, batch_id) REFERENCES production_batches(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, stage_instance_id) REFERENCES production_stage_instances(organization_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX production_updates_idempotency_idx
  ON production_updates (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE production_assignments (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  stage_instance_id uuid NOT NULL,
  department_id uuid NOT NULL,
  worker_name text,
  worker_code text,
  assigned_quantity int NOT NULL CHECK (assigned_quantity > 0),
  shift_name text NOT NULL DEFAULT 'day',
  status text NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned', 'active', 'completed', 'reassigned', 'cancelled')),
  assigned_by_user_id uuid REFERENCES users(id),
  notes text,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, stage_instance_id) REFERENCES production_stage_instances(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, department_id) REFERENCES departments(organization_id, id)
);

CREATE UNIQUE INDEX production_assignments_idempotency_idx
  ON production_assignments (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Quality control
CREATE TABLE quality_checks (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL,
  stage_instance_id uuid NOT NULL,
  inspector_user_id uuid REFERENCES users(id),
  inspector_name text NOT NULL,
  inspected_quantity int NOT NULL CHECK (inspected_quantity > 0),
  passed_quantity int NOT NULL DEFAULT 0 CHECK (passed_quantity >= 0),
  rejected_quantity int NOT NULL DEFAULT 0 CHECK (rejected_quantity >= 0),
  rework_quantity int NOT NULL DEFAULT 0 CHECK (rework_quantity >= 0),
  status text NOT NULL CHECK (status IN ('pending', 'passed', 'rework_required', 'rejected')),
  notes text,
  checked_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  CHECK (passed_quantity + rejected_quantity + rework_quantity = inspected_quantity),
  FOREIGN KEY (organization_id, batch_id) REFERENCES production_batches(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, stage_instance_id) REFERENCES production_stage_instances(organization_id, id) ON DELETE CASCADE
);

CREATE TABLE quality_defects (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  quality_check_id uuid NOT NULL,
  defect_code text NOT NULL,
  description text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('minor', 'major', 'critical')),
  quantity int NOT NULL CHECK (quantity > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, quality_check_id) REFERENCES quality_checks(organization_id, id) ON DELETE CASCADE
);

CREATE TABLE quality_check_results (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  quality_check_id uuid NOT NULL,
  criterion text NOT NULL,
  result text NOT NULL CHECK (result IN ('pass', 'fail', 'warn')),
  measured_value text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, quality_check_id) REFERENCES quality_checks(organization_id, id) ON DELETE CASCADE
);

-- Agent infrastructure & audit
CREATE TABLE agent_runs (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  initiated_by_user_id uuid REFERENCES users(id),
  omega_run_id text,
  order_id uuid,
  order_number text,
  goal text NOT NULL,
  provider_mode text NOT NULL DEFAULT 'omega-local-deterministic',
  model_name text,
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'investigating', 'awaiting_approval', 'executing', 'verifying', 'completed', 'failed', 'interrupted')
  ),
  current_step text NOT NULL DEFAULT 'init',
  diagnosis jsonb,
  recovery_plan jsonb,
  verification_summary jsonb,
  missing_information jsonb NOT NULL DEFAULT '[]'::jsonb,
  error_message text,
  trace_id text,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, order_id) REFERENCES orders(organization_id, id) ON DELETE SET NULL (order_id)
);

CREATE TABLE agent_checkpoints (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL,
  step_number int NOT NULL CHECK (step_number >= 0),
  step_name text NOT NULL,
  status text NOT NULL CHECK (status IN ('started', 'completed', 'interrupted', 'failed')),
  state_snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, run_id, step_number),
  FOREIGN KEY (organization_id, run_id) REFERENCES agent_runs(organization_id, id) ON DELETE CASCADE
);

CREATE TABLE agent_tool_executions (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL,
  tool_name text NOT NULL,
  idempotency_key text,
  input_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_payload jsonb,
  status text NOT NULL CHECK (status IN ('started', 'succeeded', 'failed', 'reused')),
  verified_state jsonb,
  duration_ms int,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, run_id) REFERENCES agent_runs(organization_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX agent_tool_executions_idempotency_idx
  ON agent_tool_executions (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE agent_approvals (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL,
  action_type text NOT NULL,
  action_summary text NOT NULL,
  consequences text NOT NULL,
  tool_name text NOT NULL,
  tool_args jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'executed', 'failed')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by_user_id uuid REFERENCES users(id),
  decided_at timestamptz,
  decision_note text,
  execution_result jsonb,
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, idempotency_key),
  FOREIGN KEY (organization_id, run_id) REFERENCES agent_runs(organization_id, id) ON DELETE CASCADE
);

CREATE TABLE omega_durable_runs (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  run_id text NOT NULL,
  status text NOT NULL,
  payload jsonb NOT NULL,
  lease_owner text,
  lease_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, run_id)
);

CREATE TABLE audit_logs (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'agent', 'system')),
  actor_user_id uuid REFERENCES users(id),
  agent_run_id uuid,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  status text NOT NULL CHECK (status IN ('success', 'rejected', 'failed', 'pending_approval')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, agent_run_id) REFERENCES agent_runs(organization_id, id) ON DELETE SET NULL (agent_run_id)
);

-- Indexes for query performance
CREATE INDEX orders_org_status_delivery_idx ON orders (organization_id, status, expected_delivery_date);
CREATE INDEX material_allocations_org_order_idx ON material_allocations (organization_id, order_id);
CREATE INDEX material_receipts_org_material_idx ON material_receipts (organization_id, material_id, status);
CREATE INDEX production_batches_org_order_idx ON production_batches (organization_id, order_id);
CREATE INDEX production_stage_instances_org_batch_pos_idx ON production_stage_instances (organization_id, batch_id, position);
CREATE INDEX production_stage_instances_org_status_idx ON production_stage_instances (organization_id, status);
CREATE INDEX quality_checks_org_batch_idx ON quality_checks (organization_id, batch_id);
CREATE INDEX agent_runs_org_order_idx ON agent_runs (organization_id, order_id, created_at DESC);
CREATE INDEX agent_approvals_org_run_status_idx ON agent_approvals (organization_id, run_id, status);
CREATE INDEX audit_logs_org_created_idx ON audit_logs (organization_id, created_at DESC);
CREATE INDEX refresh_tokens_user_expires_idx ON refresh_tokens (user_id, expires_at);

-- Enable + FORCE RLS on all new tenant-scoped tables and grant privileges to app_user
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'manufacturing_units',
    'departments',
    'production_workflows',
    'production_workflow_stages',
    'stage_dependencies',
    'orders',
    'order_items',
    'order_status_history',
    'materials',
    'inventory_items',
    'material_receipts',
    'material_allocations',
    'inventory_movements',
    'production_batches',
    'production_stage_instances',
    'production_updates',
    'production_assignments',
    'quality_checks',
    'quality_defects',
    'quality_check_results',
    'agent_runs',
    'agent_checkpoints',
    'agent_tool_executions',
    'agent_approvals',
    'omega_durable_runs',
    'audit_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I USING (organization_id = nullif(current_setting(''app.org_id'', true), '''')::uuid)',
      t
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
  END LOOP;
END $$;

GRANT SELECT ON schema_migrations TO app_user;

-- Extend Owner permissions created by create_org while preserving 0002_auth untouched
CREATE OR REPLACE FUNCTION create_org(u uuid, n text, g text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  o uuid;
  r uuid;
BEGIN
  INSERT INTO organizations(legal_name, gstin) VALUES (n, g) RETURNING id INTO o;
  INSERT INTO memberships(organization_id, user_id) VALUES (o, u);
  INSERT INTO roles(organization_id, name) VALUES (o, 'Owner') RETURNING id INTO r;
  INSERT INTO role_permissions(organization_id, role_id, permission)
  SELECT o, r, unnest(ARRAY[
    'workflows.read',
    'workflows.manage',
    'organizations.manage',
    'orders.read',
    'orders.manage',
    'inventory.read',
    'inventory.manage',
    'production.read',
    'production.manage',
    'quality.read',
    'quality.manage',
    'agent.run',
    'agent.approve',
    'audit.read'
  ]);
  INSERT INTO member_roles(organization_id, user_id, role_id) VALUES (o, u, r);
  RETURN o;
END $$;

-- Backfill new permissions on any existing Owner roles safely
INSERT INTO role_permissions (organization_id, role_id, permission)
SELECT r.organization_id, r.id, p.perm
FROM roles r
CROSS JOIN (
  VALUES
    ('workflows.read'),
    ('workflows.manage'),
    ('organizations.manage'),
    ('orders.read'),
    ('orders.manage'),
    ('inventory.read'),
    ('inventory.manage'),
    ('production.read'),
    ('production.manage'),
    ('quality.read'),
    ('quality.manage'),
    ('agent.run'),
    ('agent.approve'),
    ('audit.read')
) AS p(perm)
WHERE r.name = 'Owner'
ON CONFLICT (organization_id, role_id, permission) DO NOTHING;

-- Safe SECURITY DEFINER read helpers for authenticated user profile & org listing
CREATE OR REPLACE FUNCTION auth_user_by_id(u uuid)
RETURNS TABLE(id uuid, email text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT u_tbl.id, u_tbl.email
  FROM users u_tbl
  WHERE u_tbl.id = u;
$$;

CREATE OR REPLACE FUNCTION user_organizations(u uuid)
RETURNS TABLE(
  organization_id uuid,
  legal_name text,
  gstin text,
  gstin_status text,
  active boolean,
  permissions text[]
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    o.id AS organization_id,
    o.legal_name,
    o.gstin,
    o.gstin_status,
    m.active,
    COALESCE(
      ARRAY(
        SELECT DISTINCT rp.permission
        FROM member_roles mr
        JOIN role_permissions rp USING (organization_id, role_id)
        WHERE mr.organization_id = o.id
          AND mr.user_id = u
        ORDER BY rp.permission
      ),
      ARRAY[]::text[]
    ) AS permissions
  FROM memberships m
  JOIN organizations o ON o.id = m.organization_id
  WHERE m.user_id = u
    AND m.active = true
  ORDER BY o.legal_name;
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT oid
    FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND prosecdef
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_api', f);
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, checksum)
VALUES
  ('0001_foundation', 'preapplied-phase-1a'),
  ('0002_auth', 'preapplied-phase-1a'),
  ('0003_manufacturing_core', 'applied-transactional')
ON CONFLICT (version) DO NOTHING;

COMMIT;
