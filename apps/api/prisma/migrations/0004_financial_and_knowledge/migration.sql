BEGIN;

-- 1. Optional monetary valuation columns on orders (nullable so unpriced orders remain distinguishable from zero)
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'INR';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS total_amount numeric(14, 2) CHECK (total_amount IS NULL OR total_amount >= 0);

-- 2. Normalized Invoice & Payment Transaction Ledger (never infer collected revenue from order totals)
CREATE TABLE IF NOT EXISTS invoices (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid,
  invoice_number text NOT NULL,
  currency text NOT NULL DEFAULT 'INR',
  subtotal_amount numeric(14, 2) NOT NULL CHECK (subtotal_amount >= 0),
  tax_amount numeric(14, 2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  total_amount numeric(14, 2) NOT NULL CHECK (total_amount >= 0),
  status text NOT NULL DEFAULT 'issued' CHECK (
    status IN ('draft', 'issued', 'partially_paid', 'paid', 'cancelled', 'void')
  ),
  issued_at timestamptz,
  due_date date,
  notes text,
  created_by_user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, invoice_number),
  FOREIGN KEY (organization_id, order_id) REFERENCES orders(organization_id, id) ON DELETE SET NULL (order_id)
);

CREATE TABLE IF NOT EXISTS payment_transactions (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL,
  order_id uuid,
  payment_reference text NOT NULL,
  amount numeric(14, 2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'INR',
  payment_method text NOT NULL DEFAULT 'bank_transfer' CHECK (
    payment_method IN ('bank_transfer', 'upi', 'card', 'lc', 'cash', 'other')
  ),
  status text NOT NULL DEFAULT 'completed' CHECK (
    status IN ('pending', 'completed', 'reversed', 'failed')
  ),
  received_at timestamptz NOT NULL DEFAULT now(),
  idempotency_key text,
  notes text,
  recorded_by_user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, payment_reference),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, order_id) REFERENCES orders(organization_id, id) ON DELETE SET NULL (order_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS payment_transactions_idempotency_idx
  ON payment_transactions (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS invoices_org_status_issued_idx ON invoices (organization_id, status, issued_at DESC);
CREATE INDEX IF NOT EXISTS payment_transactions_org_received_idx ON payment_transactions (organization_id, status, received_at DESC);

-- 3. Authoritative PostgreSQL metadata registry for Qdrant SOP & incident documents
CREATE TABLE IF NOT EXISTS knowledge_documents (
  organization_id uuid NOT NULL REFERENCES organizations(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  doc_key text NOT NULL,
  title text NOT NULL,
  category text NOT NULL CHECK (
    category IN ('sop', 'cutting', 'stitching', 'overlock', 'finishing', 'packing', 'quality', 'material_handling', 'incident', 'playbook')
  ),
  version text NOT NULL DEFAULT '1.0',
  source_type text NOT NULL DEFAULT 'sop_markdown',
  content_hash text NOT NULL,
  chunk_count int NOT NULL DEFAULT 0 CHECK (chunk_count >= 0),
  qdrant_collection text,
  qdrant_synced boolean NOT NULL DEFAULT false,
  raw_content text NOT NULL,
  created_by_user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, doc_key, version)
);

-- 4. Conversational analytics, execution mode honesty, and citation storage on agent_runs
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS execution_mode text NOT NULL DEFAULT 'production';
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS conversation_history jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS structured_answer jsonb;
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS knowledge_citations jsonb NOT NULL DEFAULT '[]'::jsonb;

-- 5. Enable + FORCE RLS & grant privileges to app_user
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoices', 'payment_transactions', 'knowledge_documents']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I USING (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid) WITH CHECK (organization_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)',
      t
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
  END LOOP;
END $$;

-- 6. Extend create_org permissions (preserving exact 0002/0003 signature and schema columns) and backfill existing Owner roles for finance.* & knowledge.*
CREATE OR REPLACE FUNCTION create_org(u uuid, n text, g text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o uuid;
  r uuid;
  perm text;
BEGIN
  INSERT INTO organizations(legal_name, gstin) VALUES (n, g) RETURNING id INTO o;
  INSERT INTO memberships(organization_id, user_id) VALUES (o, u);
  INSERT INTO roles(organization_id, name) VALUES (o, 'Owner') RETURNING id INTO r;
  INSERT INTO member_roles(organization_id, user_id, role_id) VALUES (o, u, r);
  FOREACH perm IN ARRAY ARRAY[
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
    'finance.read',
    'finance.manage',
    'knowledge.read',
    'knowledge.manage',
    'agent.run',
    'agent.approve',
    'audit.read'
  ]
  LOOP
    INSERT INTO role_permissions(organization_id, role_id, permission)
    VALUES (o, r, perm)
    ON CONFLICT DO NOTHING;
  END LOOP;
  RETURN o;
END $$;

REVOKE ALL ON FUNCTION create_org(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_org(uuid, text, text) TO app_api;

INSERT INTO role_permissions (organization_id, role_id, permission)
SELECT r.organization_id, r.id, perm
FROM roles r
CROSS JOIN UNNEST(ARRAY[
  'finance.read',
  'finance.manage',
  'knowledge.read',
  'knowledge.manage'
]) AS perm
WHERE r.name = 'Owner'
ON CONFLICT DO NOTHING;

INSERT INTO schema_migrations (version, checksum)
VALUES ('0004_financial_and_knowledge', '0004_financial_and_knowledge_v1')
ON CONFLICT (version) DO NOTHING;

COMMIT;
