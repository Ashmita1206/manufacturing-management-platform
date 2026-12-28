const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const jwt = require('jsonwebtoken');

const BASE_URL = process.env.API_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;

const call = async (method, path, body, token, rawAuthHeader) => {
  const headers = { 'content-type': 'application/json' };
  if (rawAuthHeader !== undefined) {
    headers.authorization = rawAuthHeader;
  } else if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  const r = await fetch(`${BASE_URL}${path}`, {
    method,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    headers,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test('auth, JWT validation, permissions, and tenant isolation', async () => {
  const secret = process.env.JWT_SECRET;
  assert.ok(secret && secret.length >= 32, 'JWT_SECRET env var (32+ chars) is required to run integration tests');

  const runId = randomBytes(4).toString('hex');
  const emailA = `a.${runId}@example.com`;
  const emailB = `b.${runId}@example.com`;
  const credA = { email: emailA, password: 'long-password-1' };
  const credB = { email: emailB, password: 'long-password-2' };

  // Registration & duplicate/case-insensitivity/validation
  const regA = await call('POST', '/auth/register', credA);
  assert.equal(regA.status, 201);
  assert.ok(regA.body?.accessToken && regA.body?.refreshToken);

  const regB = await call('POST', '/auth/register', credB);
  assert.equal(regB.status, 201);

  assert.equal((await call('POST', '/auth/register', credA)).status, 409);
  assert.equal((await call('POST', '/auth/register', { email: emailA.toUpperCase(), password: 'long-password-1' })).status, 409);
  assert.equal((await call('POST', '/auth/register', { email: `short.${runId}@example.com`, password: 'short' })).status, 400);
  assert.equal((await call('POST', '/auth/register', { email: 'not-an-email', password: 'long-password-1' })).status, 400);
  assert.equal((await call('POST', '/auth/register', { email: `extra.${runId}@example.com`, password: 'long-password-1', role: 'Owner' })).status, 400);

  // Login
  assert.equal((await call('POST', '/auth/login', credA)).status, 200);
  assert.equal((await call('POST', '/auth/login', { email: emailA.toUpperCase(), password: 'long-password-1' })).status, 200);
  assert.equal((await call('POST', '/auth/login', { email: emailA, password: 'wrong-password' })).status, 401);
  assert.equal((await call('POST', '/auth/login', { email: `missing.${runId}@example.com`, password: 'long-password-1' })).status, 401);

  // JWT header, signature, claims & expiry checks
  const a = regA.body;
  const b = regB.body;
  const expired = jwt.sign({ sub: '00000000-0000-0000-0000-000000000001', exp: 1 }, secret);
  const wrongSecret = jwt.sign({ sub: '00000000-0000-0000-0000-000000000001' }, 'other-secret-at-least-32-characters-long', { expiresIn: '5m' });
  const noExp = jwt.sign({ sub: '00000000-0000-0000-0000-000000000001' }, secret);
  const nonUuidSub = jwt.sign({ sub: 'not-a-uuid' }, secret, { expiresIn: '5m' });
  const missingUserSub = jwt.sign({ sub: '00000000-0000-0000-0000-000000000099' }, secret, { expiresIn: '5m' });
  const algNone = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from('{"sub":"00000000-0000-0000-0000-000000000001","exp":9999999999}').toString('base64url')}.`;

  assert.equal((await call('POST', '/organizations', { legalName: 'Z' })).status, 401);
  assert.equal((await call('POST', '/organizations', { legalName: 'Z' }, undefined, a.accessToken)).status, 401);
  assert.equal((await call('POST', '/organizations', { legalName: 'Z' }, undefined, `Basic ${a.accessToken}`)).status, 401);
  assert.equal((await call('POST', '/organizations', { legalName: 'Z' }, undefined, 'Bearer   ')).status, 401);
  assert.equal((await call('POST', '/organizations', { legalName: 'Z' }, expired)).status, 401);
  assert.equal((await call('POST', '/organizations', { legalName: 'Z' }, wrongSecret)).status, 401);
  assert.equal((await call('POST', '/organizations', { legalName: 'Z' }, noExp)).status, 401);
  assert.equal((await call('POST', '/organizations', { legalName: 'Z' }, nonUuidSub)).status, 401);
  assert.equal((await call('POST', '/organizations', { legalName: 'Z' }, missingUserSub)).status, 401);
  assert.equal((await call('POST', '/organizations', { legalName: 'Z' }, algNone)).status, 401);

  // Refresh rotation & logout revocation
  assert.equal((await call('POST', '/auth/refresh', { refreshToken: '' })).status, 400);
  assert.equal((await call('POST', '/auth/refresh', { refreshToken: 'unknown-token' })).status, 401);
  const rotated = await call('POST', '/auth/refresh', { refreshToken: a.refreshToken });
  assert.equal(rotated.status, 200);
  assert.ok(rotated.body?.accessToken && rotated.body?.refreshToken);
  assert.notEqual(rotated.body.refreshToken, a.refreshToken);
  assert.equal((await call('POST', '/auth/refresh', { refreshToken: a.refreshToken })).status, 401);

  assert.equal((await call('POST', '/auth/logout', { refreshToken: '' })).status, 400);
  assert.equal((await call('POST', '/auth/logout', { refreshToken: rotated.body.refreshToken })).status, 204);
  assert.equal((await call('POST', '/auth/refresh', { refreshToken: rotated.body.refreshToken })).status, 401);

  // Organizations, GSTIN, input validation
  assert.equal((await call('POST', '/organizations', { legalName: '   ' }, a.accessToken)).status, 400);
  assert.equal((await call('POST', '/organizations', { legalName: 'Bad GST', gstin: 'INVALID' }, a.accessToken)).status, 400);

  const orgA = await call('POST', '/organizations', { legalName: 'Org A' }, a.accessToken);
  assert.equal(orgA.status, 201);
  const A = orgA.body.id;

  const orgB = await call('POST', '/organizations', { legalName: 'Org B', gstin: '27ABCDE1234F1Z5' }, b.accessToken);
  assert.equal(orgB.status, 201);
  const B = orgB.body.id;

  // Workflows & stages validation
  assert.equal((await call('POST', `/organizations/${B}/workflows`, { name: '   ' }, b.accessToken)).status, 400);
  assert.equal((await call('POST', `/organizations/${B}/workflows`, { name: 'Inject', organizationId: A }, b.accessToken)).status, 400);

  const wfRes = await call('POST', `/organizations/${B}/workflows`, { name: 'B flow' }, b.accessToken);
  assert.equal(wfRes.status, 201);
  const wf = wfRes.body.id;

  assert.equal((await call('POST', `/organizations/${B}/workflows`, { name: 'B flow' }, b.accessToken)).status, 409);

  assert.equal((await call('POST', `/organizations/${B}/workflows/${wf}/stages`, { name: 'Melt', position: 1, needsQc: true }, b.accessToken)).status, 201);
  assert.equal((await call('POST', `/organizations/${B}/workflows/${wf}/stages`, { name: 'Duplicate Pos', position: 1 }, b.accessToken)).status, 409);
  assert.equal((await call('POST', `/organizations/${B}/workflows/${wf}/stages`, { name: 'Zero Pos', position: 0 }, b.accessToken)).status, 400);
  assert.equal((await call('POST', `/organizations/${B}/workflows/${wf}/stages`, { name: 'Overflow Pos', position: 2147483648 }, b.accessToken)).status, 400);
  assert.equal((await call('POST', `/organizations/${B}/workflows/${wf}/stages`, { name: '   ', position: 2 }, b.accessToken)).status, 400);

  // Cross-tenant isolation & membership enforcement
  assert.equal((await call('GET', `/organizations/${B}/workflows`, undefined, a.accessToken)).status, 403);
  assert.equal((await call('POST', `/organizations/${B}/workflows`, { name: 'x' }, a.accessToken)).status, 403);
  assert.equal((await call('POST', `/organizations/${B}/workflows/${wf}/stages`, { name: 'x', position: 2 }, a.accessToken)).status, 403);
  assert.equal((await call('POST', `/organizations/${A}/workflows/${wf}/stages`, { name: 'x', position: 2 }, a.accessToken)).status, 404);
  assert.equal((await call('GET', '/organizations/not-a-uuid/workflows', undefined, a.accessToken)).status, 403);
  assert.equal((await call('GET', '/organizations/00000000-0000-0000-0000-000000000099/workflows', undefined, a.accessToken)).status, 403);

  // Concurrent requests across orgs verify transaction-scoped pool context never leaks
  const many = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      call('GET', `/organizations/${i % 2 ? B : A}/workflows`, undefined, (i % 2 ? b : a).accessToken),
    ),
  );
  many.forEach((r, i) => {
    assert.equal(r.status, 200);
    assert.equal(r.body.length, i % 2);
  });

  // Same workflow name is allowed in a separate organization
  assert.equal((await call('POST', `/organizations/${A}/workflows`, { name: 'B flow' }, a.accessToken)).status, 201);
});
