INSERT INTO organizations(id,legal_name) VALUES ('00000000-0000-0000-0000-00000000000a','A'),('00000000-0000-0000-0000-00000000000b','B');
INSERT INTO workflows(organization_id,id,name) VALUES ('00000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-0000000000b1','B flow');
SET ROLE app_user;
DO $$ DECLARE n int; BEGIN
  SELECT count(*) INTO n FROM workflows; ASSERT n=0, 'no context must see nothing';
  PERFORM set_config('app.org_id','00000000-0000-0000-0000-00000000000a',false);
  SELECT count(*) INTO n FROM workflows; ASSERT n=0, 'A read B';
  UPDATE workflows SET name='x'; GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=0, 'A updated B';
  DELETE FROM workflows; GET DIAGNOSTICS n=ROW_COUNT; ASSERT n=0, 'A deleted B';
  BEGIN INSERT INTO workflows(organization_id,name) VALUES ('00000000-0000-0000-0000-00000000000b','x');
    RAISE 'A inserted into B'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN INSERT INTO workflow_stages(organization_id,workflow_id,name,position)
    VALUES ('00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000b1','x',1);
    RAISE 'cross-tenant link'; EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  RAISE NOTICE 'ISOLATION TESTS PASSED';
END $$;
