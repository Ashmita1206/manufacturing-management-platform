# Decisions
1. New independent project; modular monolith (NestJS + Prisma planned), separate Python AI service later.
2. Tenant isolation in PostgreSQL: row-level security plus composite foreign keys. The API must connect as a member of `app_user` (never a superuser or table owner) and set `app.org_id` locally per transaction, only after checking membership and permissions.
3. Roles, permissions, and workflow stages are per-organization data, never hardcoded.
4. Organization signup and login use privileged `SECURITY DEFINER` database functions; `app_user` and `app_api` have no direct table privileges on `users` or `refresh_tokens`.
5. Keep `apps/api` as a standalone npm package without root-level npm workspaces for now: there is currently only one Node/TypeScript package (`apps/api`), a separate Python AI service is planned later, and keeping `apps/api` self-contained preserves `apps/api/package-lock.json` without premature monorepo hoisting.
6. Harden all `SECURITY DEFINER` functions with `SET search_path = public, pg_temp` so session-created temp tables cannot shadow `public` tables, revoke `EXECUTE` from `PUBLIC`, and grant `EXECUTE` only to `app_api`.
7. Enforce strict Bearer JWT verification (`HS256`, required `exp` claim, valid UUID `sub`), async `scrypt` password hashing with constant-time verification, strict startup environment validation, and schema readiness verification before accepting HTTP traffic.
