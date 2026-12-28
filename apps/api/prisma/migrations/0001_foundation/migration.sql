CREATE TABLE organizations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), legal_name text NOT NULL, gstin text,
  gstin_status text NOT NULL DEFAULT 'unverified', settings jsonb NOT NULL DEFAULT '{}');
CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE, password_hash text NOT NULL);
CREATE TABLE memberships(organization_id uuid REFERENCES organizations, user_id uuid REFERENCES users,
  active boolean NOT NULL DEFAULT true, PRIMARY KEY(organization_id,user_id));
CREATE TABLE roles(organization_id uuid REFERENCES organizations, id uuid DEFAULT gen_random_uuid(), name text NOT NULL,
  PRIMARY KEY(organization_id,id), UNIQUE(organization_id,name));
CREATE TABLE role_permissions(organization_id uuid, role_id uuid, permission text,
  PRIMARY KEY(organization_id,role_id,permission), FOREIGN KEY(organization_id,role_id) REFERENCES roles ON DELETE CASCADE);
CREATE TABLE member_roles(organization_id uuid, user_id uuid, role_id uuid, PRIMARY KEY(organization_id,user_id,role_id),
  FOREIGN KEY(organization_id,user_id) REFERENCES memberships, FOREIGN KEY(organization_id,role_id) REFERENCES roles);
CREATE TABLE workflows(organization_id uuid REFERENCES organizations, id uuid DEFAULT gen_random_uuid(), name text NOT NULL,
  PRIMARY KEY(organization_id,id), UNIQUE(organization_id,name));
CREATE TABLE workflow_stages(organization_id uuid, id uuid DEFAULT gen_random_uuid(), workflow_id uuid NOT NULL,
  name text NOT NULL, position int NOT NULL CHECK(position>0), enabled boolean NOT NULL DEFAULT true,
  required boolean NOT NULL DEFAULT true, needs_qc boolean NOT NULL DEFAULT false,
  PRIMARY KEY(organization_id,id), UNIQUE(workflow_id,position) DEFERRABLE,
  FOREIGN KEY(organization_id,workflow_id) REFERENCES workflows ON DELETE CASCADE);

CREATE ROLE app_user NOLOGIN;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['organizations','memberships','roles','role_permissions','member_roles','workflows','workflow_stages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (%I = nullif(current_setting(''app.org_id'',true),'''')::uuid)',
      t, CASE t WHEN 'organizations' THEN 'id' ELSE 'organization_id' END);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON %I TO app_user', t);
  END LOOP; END $$;
