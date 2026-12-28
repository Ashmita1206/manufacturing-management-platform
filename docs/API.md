# Manufacturing Management Platform — API Reference

Base URL (default): `http://localhost:3000`

All JSON endpoints enforce strict payload validation (`whitelist: true`, `forbidNonWhitelisted: true`): unknown properties in request bodies return `400 Bad Request`. Rate limiting defaults to `30` requests per `60` seconds per client (`RATE_LIMIT` env var).

## Authentication & Authorization Model

- **Access Token**: Short-lived `HS256` JWT (`expiresIn: 15m`) carrying `sub` (user UUID) and `exp`.
  - Send in header: `Authorization: Bearer <accessToken>`
  - Missing header, non-`Bearer` scheme, invalid signature, missing `exp`, expired token, or non-UUID `sub` returns `401 Unauthorized`.
- **Refresh Token**: 32-byte random hex secret (`64` hex chars), stored in PostgreSQL as a SHA-256 hash (`expires_at` default `7 days`).
  - Single-use rotation: calling `POST /auth/refresh` revokes the submitted token and issues a new `{ accessToken, refreshToken }` pair. Reusing an already-revoked or expired token returns `401 Unauthorized`.
  - Calling `POST /auth/logout` revokes the submitted refresh token (`204 No Content`). Existing access tokens remain valid until their 15-minute expiry.
- **Organization Permissions**:
  - Creating an organization (`POST /organizations`) creates an active membership for the caller, an `Owner` role with `workflows.read` and `workflows.manage`, and binds the caller to that role.
  - Organization-scoped endpoints require an active membership in `:org` and the required permission:

| Endpoint | Auth | Required Permission |
| --- | --- | --- |
| `POST /auth/register` | Public | None |
| `POST /auth/login` | Public | None |
| `POST /auth/refresh` | Public (refresh token body) | None |
| `POST /auth/logout` | Public (refresh token body) | None |
| `POST /organizations` | Bearer JWT | Authenticated user |
| `GET /organizations/:org/workflows` | Bearer JWT | Active member + `workflows.read` |
| `POST /organizations/:org/workflows` | Bearer JWT | Active member + `workflows.manage` |
| `POST /organizations/:org/workflows/:wf/stages` | Bearer JWT | Active member + `workflows.manage` |

---

## Endpoints

### 1. Register User
`POST /auth/register`

- **Auth**: None
- **Body**:
  - `email` (string, valid email, max 320 chars, stored lowercased)
  - `password` (string, 10–128 chars)

**Example Request**:
```json
{
  "email": "owner@example.com",
  "password": "strong-password-123"
}
```

**Example Response (`201 Created`)**:
```json
{
  "accessToken": "<jwt>",
  "refreshToken": "<64-hex-token>"
}
```

**Errors**: `400 Bad Request` (validation error), `409 Conflict` (email already registered), `429 Too Many Requests`.

---

### 2. Login
`POST /auth/login`

- **Auth**: None
- **Body**:
  - `email` (string, valid email, max 320 chars)
  - `password` (string, 10–128 chars)

**Example Request**:
```json
{
  "email": "owner@example.com",
  "password": "strong-password-123"
}
```

**Example Response (`200 OK`)**:
```json
{
  "accessToken": "<jwt>",
  "refreshToken": "<64-hex-token>"
}
```

**Errors**: `400 Bad Request`, `401 Unauthorized` (invalid email or password), `429 Too Many Requests`.

---

### 3. Refresh Session
`POST /auth/refresh`

- **Auth**: None (presents refresh token in JSON body)
- **Body**:
  - `refreshToken` (non-empty string, max 256 chars)

**Example Request**:
```json
{
  "refreshToken": "<64-hex-token>"
}
```

**Example Response (`200 OK`)**:
```json
{
  "accessToken": "<new-jwt>",
  "refreshToken": "<new-64-hex-token>"
}
```

**Errors**: `400 Bad Request`, `401 Unauthorized` (unknown, expired, or already-used/revoked token), `429 Too Many Requests`.

---

### 4. Logout
`POST /auth/logout`

- **Auth**: None (revokes the provided refresh token)
- **Body**:
  - `refreshToken` (non-empty string, max 256 chars)

**Example Request**:
```json
{
  "refreshToken": "<64-hex-token>"
}
```

**Response**: `204 No Content` (idempotent; empty body).

**Errors**: `400 Bad Request`, `429 Too Many Requests`.

---

### 5. Create Organization
`POST /organizations`

- **Auth**: `Authorization: Bearer <accessToken>`
- **Body**:
  - `legalName` (non-empty non-whitespace string, max 200 chars)
  - `gstin` (optional Indian GSTIN matching `^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$`)

**Example Request**:
```json
{
  "legalName": "Acme Precision Castings Pvt Ltd",
  "gstin": "27ABCDE1234F1Z5"
}
```

**Example Response (`201 Created`)**:
```json
{
  "id": "b8c4e4a1-4a94-4d30-8c34-61e4b8c3b812"
}
```

**Errors**: `400 Bad Request`, `401 Unauthorized`, `429 Too Many Requests`.

---

### 6. List Workflows (with Stages)
`GET /organizations/:org/workflows`

- **Auth**: `Authorization: Bearer <accessToken>`
- **Permission**: `workflows.read` in `:org`
- **Path Parameters**:
  - `org`: Organization UUID

**Example Response (`200 OK`)**:
```json
[
  {
    "id": "4e19f70f-1c4a-4cf8-8a74-bc38cb6bb030",
    "name": "Sand Casting Line",
    "stages": [
      {
        "organization_id": "b8c4e4a1-4a94-4d30-8c34-61e4b8c3b812",
        "id": "2c8d55ea-6a0a-4a53-98aa-18510f0d1b7c",
        "workflow_id": "4e19f70f-1c4a-4cf8-8a74-bc38cb6bb030",
        "name": "Melting",
        "position": 1,
        "enabled": true,
        "required": true,
        "needs_qc": true
      }
    ]
  }
]
```

**Errors**: `401 Unauthorized`, `403 Forbidden` (non-member, inactive membership, missing permission, or non-UUID `:org`), `429 Too Many Requests`.

---

### 7. Create Workflow
`POST /organizations/:org/workflows`

- **Auth**: `Authorization: Bearer <accessToken>`
- **Permission**: `workflows.manage` in `:org`
- **Path Parameters**:
  - `org`: Organization UUID
- **Body**:
  - `name` (non-empty non-whitespace string, max 200 chars; unique per organization)

**Example Request**:
```json
{
  "name": "Sand Casting Line"
}
```

**Example Response (`201 Created`)**:
```json
{
  "id": "4e19f70f-1c4a-4cf8-8a74-bc38cb6bb030"
}
```

**Errors**: `400 Bad Request`, `401 Unauthorized`, `403 Forbidden`, `409 Conflict` (duplicate workflow name within the organization), `429 Too Many Requests`.

---

### 8. Add Workflow Stage
`POST /organizations/:org/workflows/:wf/stages`

- **Auth**: `Authorization: Bearer <accessToken>`
- **Permission**: `workflows.manage` in `:org`
- **Path Parameters**:
  - `org`: Organization UUID
  - `wf`: Workflow UUID belonging to `:org`
- **Body**:
  - `name` (non-empty non-whitespace string, max 200 chars)
  - `position` (integer, `1..2147483647`, unique within the workflow)
  - `required` (optional boolean, default `true`)
  - `needsQc` (optional boolean, default `false`)

**Example Request**:
```json
{
  "name": "Melting",
  "position": 1,
  "required": true,
  "needsQc": true
}
```

**Example Response (`201 Created`)**:
```json
{
  "id": "2c8d55ea-6a0a-4a53-98aa-18510f0d1b7c"
}
```

**Errors**: `400 Bad Request`, `401 Unauthorized`, `403 Forbidden`, `404 Not Found` (workflow does not exist in `:org`, including cross-tenant workflow UUIDs), `409 Conflict` (duplicate stage position in workflow), `429 Too Many Requests`.

---

## Environment Configuration

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | — | Must connect as `app_api` (`postgres://` or `postgresql://`), never a superuser or table owner |
| `JWT_SECRET` | Yes | — | At least 32 non-whitespace characters |
| `PORT` | No | `3000` | Valid TCP port (`1..65535`) |
| `RATE_LIMIT` | No | `30` | Max requests per 60-second window |
| `DB_POOL_MAX` | No | `20` | Max PostgreSQL pool connections (`1..100`) |
