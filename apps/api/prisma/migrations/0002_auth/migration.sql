CREATE TABLE refresh_tokens(hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users, expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days', revoked boolean NOT NULL DEFAULT false);
CREATE ROLE app_api LOGIN IN ROLE app_user;
CREATE FUNCTION auth_register(e text,p text) RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path=public, pg_temp AS 'INSERT INTO users(email,password_hash) VALUES(lower(e),p) RETURNING id';
CREATE FUNCTION auth_user(e text) RETURNS TABLE(id uuid,password_hash text) LANGUAGE sql SECURITY DEFINER SET search_path=public, pg_temp AS 'SELECT id,password_hash FROM users WHERE email=lower(e)';
CREATE FUNCTION auth_issue(u uuid,h text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=public, pg_temp AS 'INSERT INTO refresh_tokens(hash,user_id) VALUES(h,u)';
CREATE FUNCTION auth_consume(h text) RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path=public, pg_temp AS 'UPDATE refresh_tokens t SET revoked=true WHERE t.hash=h AND NOT revoked AND expires_at>now() RETURNING user_id';
CREATE FUNCTION create_org(u uuid,n text,g text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public, pg_temp AS $$
DECLARE o uuid; r uuid; BEGIN
  INSERT INTO organizations(legal_name,gstin) VALUES(n,g) RETURNING id INTO o;
  INSERT INTO memberships(organization_id,user_id) VALUES(o,u);
  INSERT INTO roles(organization_id,name) VALUES(o,'Owner') RETURNING id INTO r;
  INSERT INTO role_permissions SELECT o,r,unnest(ARRAY['workflows.read','workflows.manage']);
  INSERT INTO member_roles VALUES(o,u,r);
  RETURN o; END $$;
CREATE FUNCTION member_permissions(u uuid,o uuid) RETURNS text[] LANGUAGE sql SECURITY DEFINER SET search_path=public, pg_temp AS $$
  SELECT array(SELECT DISTINCT p.permission FROM member_roles m JOIN role_permissions p USING(organization_id,role_id) WHERE m.organization_id=o AND m.user_id=u)
  FROM memberships WHERE organization_id=o AND user_id=u AND active $$;
DO $$ DECLARE f regprocedure; BEGIN
  FOR f IN SELECT oid FROM pg_proc WHERE pronamespace='public'::regnamespace AND prosecdef LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_api', f);
  END LOOP; END $$;
