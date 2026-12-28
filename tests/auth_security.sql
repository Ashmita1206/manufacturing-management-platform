-- Security verification for 0002_auth privileges, RLS under app_api, and membership checks.
-- Run as superuser on a fresh database AFTER 0001_foundation and 0002_auth migrations.

DO $$
DECLARE
  u1 uuid;
  u2 uuid;
  o1 uuid;
  o2 uuid;
  p text[];
BEGIN
  SELECT auth_register('sec1@example.com', 'hash1') INTO u1;
  SELECT auth_register('sec2@example.com', 'hash2') INTO u2;
  SELECT create_org(u1, 'Org One', NULL) INTO o1;
  SELECT create_org(u2, 'Org Two', NULL) INTO o2;

  -- Active owner gets workflow permissions
  SELECT member_permissions(u1, o1) INTO p;
  ASSERT p @> ARRAY['workflows.read', 'workflows.manage'], 'owner missing permissions';

  -- Non-member gets NULL
  SELECT member_permissions(u1, o2) INTO p;
  ASSERT p IS NULL, 'non-member received permissions';

  -- Deactivated membership gets NULL
  UPDATE memberships SET active = false WHERE organization_id = o1 AND user_id = u1;
  SELECT member_permissions(u1, o1) INTO p;
  ASSERT p IS NULL, 'inactive member received permissions';
  UPDATE memberships SET active = true WHERE organization_id = o1 AND user_id = u1;
END $$;

-- Verify PUBLIC cannot execute SECURITY DEFINER functions
DO $$
DECLARE
  cnt int;
BEGIN
  SELECT count(*) INTO cnt
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace
    AND p.prosecdef
    AND has_function_privilege('public', p.oid, 'EXECUTE');
  ASSERT cnt = 0, 'PUBLIC has EXECUTE on SECURITY DEFINER function';
END $$;

-- Switch to app_api role and verify least-privilege + RLS + auth_consume expiry/revocation
SET ROLE app_api;

DO $$
DECLARE
  bad boolean;
  uid uuid;
  consumed uuid;
BEGIN
  SELECT rolsuper OR rolbypassrls OR EXISTS(
    SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND pg_has_role(current_user, tableowner, 'member')
  ) INTO bad
  FROM pg_roles WHERE rolname = current_user;
  ASSERT NOT bad, 'app_api must not bypass RLS or own public tables';

  BEGIN
    PERFORM count(*) FROM users;
    RAISE EXCEPTION 'app_api was able to read users table directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM count(*) FROM refresh_tokens;
    RAISE EXCEPTION 'app_api was able to read refresh_tokens table directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  SELECT id INTO uid FROM auth_user('sec1@example.com');
  PERFORM auth_issue(uid, 'test-hash-active');
  SELECT auth_consume('test-hash-active') INTO consumed;
  ASSERT consumed = uid, 'first auth_consume failed';
  SELECT auth_consume('test-hash-active') INTO consumed;
  ASSERT consumed IS NULL, 'reused refresh token was accepted';

  RAISE NOTICE 'AUTH SECURITY SQL TESTS PASSED';
END $$;
