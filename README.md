# Manufacturing Management Platform

Independent multi-tenant manufacturing platform API core built with NestJS 12 and PostgreSQL Row-Level Security (RLS).

Currently implemented:
- User registration, login, single-use refresh token rotation, and logout revocation
- Organization creation with initial active membership and `Owner` role
- Permission-checked workflow and workflow-stage endpoints (`workflows.read`, `workflows.manage`)
- PostgreSQL RLS tenant isolation (`app.org_id` scoped per transaction) and composite foreign keys

See [docs/API.md](docs/API.md) for endpoint schemas, request/response examples, authentication, and permission rules, and [docs/architecture/DECISIONS.md](docs/architecture/DECISIONS.md) for architectural decisions.

---

## Project Layout

The Node.js/TypeScript package lives in `apps/api` (`apps/api/package.json` and `apps/api/package-lock.json`), not at the repository root. A root-level npm workspace is intentionally not configured yet because `apps/api` is currently the only JavaScript/TypeScript package and a separate Python AI service is planned later.

```text
apps/api/
  prisma/migrations/
    0001_foundation/migration.sql   # Multi-tenant tables, composite FKs, app_user role, RLS policies
    0002_auth/migration.sql         # refresh_tokens, app_api role, SECURITY DEFINER auth/org functions
  src/main.ts                       # NestJS API entry point
  test/api.test.js                  # HTTP integration and security test suite
  .env.example                      # Environment variable template
tests/
  isolation.sql                     # Row-level security SQL test (runs against 0001_foundation)
  auth_security.sql                 # Auth/privilege/RLS SQL test (runs against 0001 + 0002)
docs/
  API.md                            # Complete HTTP API reference
  architecture/DECISIONS.md         # Architecture and security decisions
```

---

## Prerequisites

- **Node.js `>=22.12.0`** (verified on Node 22+ and 24; required by `@nestjs/throttler` and `--env-file-if-exists`)
- **PostgreSQL 15+** (16+ recommended), either via Docker Desktop or native Windows installation with `psql`

---

## Windows PowerShell Setup

### 1. Start PostgreSQL and create a fresh database

**Option A — Using Docker Desktop (recommended disposable local DB):**
Start Docker Desktop, then run:
```powershell
docker run -d --name mfg-postgres `
  -e POSTGRES_USER=postgres `
  -e POSTGRES_PASSWORD=postgres `
  -e POSTGRES_DB=mfg `
  -p 5432:5432 `
  postgres:16-alpine
```

**Option B — Native Windows PostgreSQL:**
If PostgreSQL is not installed yet:
```powershell
winget install PostgreSQL.PostgreSQL.16
```
Then create an empty database (for example `mfg`) with `psql`:
```powershell
$env:PGPASSWORD = "your-postgres-superuser-password"
psql -h localhost -U postgres -c "CREATE DATABASE mfg;"
```

### 2. Run SQL migrations and set the `app_api` password

Run migrations as the PostgreSQL superuser/owner (`postgres`), then set a password for the restricted `app_api` role used by the NestJS server.

**With Docker:**
```powershell
Get-Content apps\api\prisma\migrations\0001_foundation\migration.sql -Raw | docker exec -i mfg-postgres psql -U postgres -d mfg -v ON_ERROR_STOP=1
Get-Content apps\api\prisma\migrations\0002_auth\migration.sql -Raw | docker exec -i mfg-postgres psql -U postgres -d mfg -v ON_ERROR_STOP=1
docker exec -i mfg-postgres psql -U postgres -d mfg -v ON_ERROR_STOP=1 -c "ALTER ROLE app_api PASSWORD 'change-me-app-api-password';"
```

**With local `psql`:**
```powershell
$ADMIN_URL = "postgres://postgres:your-postgres-superuser-password@localhost:5432/mfg"
psql $ADMIN_URL -v ON_ERROR_STOP=1 -f apps\api\prisma\migrations\0001_foundation\migration.sql
psql $ADMIN_URL -v ON_ERROR_STOP=1 -f apps\api\prisma\migrations\0002_auth\migration.sql
psql $ADMIN_URL -v ON_ERROR_STOP=1 -c "ALTER ROLE app_api PASSWORD 'change-me-app-api-password';"
```

> **Important:** The API must connect as `app_api` (which inherits `app_user`), **never** as `postgres`, a superuser, `BYPASSRLS`, or table owner. Startup enforces this check and refuses to boot if the DB role can bypass RLS.

### 3. Install dependencies, configure `.env`, and build

```powershell
Set-Location apps\api
npm ci
Copy-Item .env.example .env
```

Edit `apps\api\.env` (never commit `.env` or share secrets in logs):
```env
DATABASE_URL=postgres://app_api:change-me-app-api-password@localhost:5432/mfg
JWT_SECRET=replace-with-a-random-32-plus-character-secret-value
PORT=3000
RATE_LIMIT=30
DB_POOL_MAX=20
```

Generate a random 32+ character `JWT_SECRET` in PowerShell if needed:
```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Build the API:
```powershell
npm run typecheck
npm run build
```

### 4. Start the API server

From `apps/api`:
```powershell
npm start
```
(`npm start` runs `node --env-file-if-exists=.env dist/main.js`, so `.env` is loaded automatically while allowing shell environment overrides.)

### 5. Run integration and SQL security tests

For integration testing (which sends a 40-request concurrency burst plus full auth/tenancy checks), run the server with a higher `RATE_LIMIT` so the throttler does not reject the test suite:

**Terminal 1 (from `apps/api`):**
```powershell
$env:RATE_LIMIT = "1000"
npm start
```

**Terminal 2 (from `apps/api`):**
```powershell
npm test
```
(`npm test` loads `JWT_SECRET` and `PORT` via `--env-file-if-exists=.env`; you can also override `API_URL` if running on a custom host/port.)

**Optional SQL-only isolation and security checks (on a disposable database):**
```powershell
# Foundation RLS test (creates disposable DB, runs 0001 + tests/isolation.sql)
docker exec -i mfg-postgres psql -U postgres -c "CREATE DATABASE mfg_iso;"
Get-Content apps\api\prisma\migrations\0001_foundation\migration.sql -Raw | docker exec -i mfg-postgres psql -U postgres -d mfg_iso -v ON_ERROR_STOP=1
Get-Content tests\isolation.sql -Raw | docker exec -i mfg-postgres psql -U postgres -d mfg_iso -v ON_ERROR_STOP=1
docker exec -i mfg-postgres psql -U postgres -c "DROP DATABASE mfg_iso;"

# Auth & privilege security SQL test (after 0001 + 0002 on disposable DB mfg_sec)
docker exec -i mfg-postgres psql -U postgres -c "CREATE DATABASE mfg_sec;"
Get-Content apps\api\prisma\migrations\0001_foundation\migration.sql -Raw | docker exec -i mfg-postgres psql -U postgres -d mfg_sec -v ON_ERROR_STOP=1
Get-Content apps\api\prisma\migrations\0002_auth\migration.sql -Raw | docker exec -i mfg-postgres psql -U postgres -d mfg_sec -v ON_ERROR_STOP=1
Get-Content tests\auth_security.sql -Raw | docker exec -i mfg-postgres psql -U postgres -d mfg_sec -v ON_ERROR_STOP=1
docker exec -i mfg-postgres psql -U postgres -c "DROP DATABASE mfg_sec;"
```

---

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | — | `postgres://` or `postgresql://` URL for the `app_api` role |
| `JWT_SECRET` | Yes | — | Secret for `HS256` JWT signing/verification (minimum 32 non-whitespace characters) |
| `PORT` | No | `3000` | HTTP listen port (`1..65535`) |
| `RATE_LIMIT` | No | `30` | Maximum HTTP requests per minute per client |
| `DB_POOL_MAX` | No | `20` | Maximum PostgreSQL pool connections (`1..100`) |

---

## Not Yet Built

Prisma schema/client integration, OpenAPI/Swagger runtime UI, password reset, member invitations, user/member deactivation endpoints, custom role management APIs, additional default roles, onboarding profile fields and logo upload, workflow edit/reorder/disable endpoints, CRM, production management, frontend, and AI service.
# manufacturing-management-platform
