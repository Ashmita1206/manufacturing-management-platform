const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { loadConfig } = require('../dist/config/env.config');
const { DatabaseService } = require('../dist/database/database.service');
const { AuditService } = require('../dist/audit/audit.service');
const { AuthService } = require('../dist/auth/auth.service');
const { DemoSeedService } = require('../dist/organizations/demo-seed.service');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--email=')) out.email = a.slice(8);
    else if (a === '--email' && argv[i + 1]) out.email = argv[++i];
    else if (a.startsWith('--password=')) out.password = a.slice(11);
    else if (a === '--password' && argv[i + 1]) out.password = argv[++i];
    else if (a.startsWith('--org=')) out.orgName = a.slice(6);
  }
  return out;
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const db = new DatabaseService(config);
  const auth = new AuthService(db, config);
  const audit = new AuditService(db);
  const seeder = new DemoSeedService(db, audit);

  try {
    await db.verifyStartupSecurityAndSchema();

    const orgName = args.orgName || process.env.DEMO_ORG_NAME || 'ThreadCraft Apparel Pvt Ltd (Demo)';
    let email = (args.email || process.env.DEMO_EMAIL || '').trim().toLowerCase();
    let password = args.password || process.env.DEMO_PASSWORD || '';
    let generatedCredentials = false;

    if (!email || !password) {
      const suffix = crypto.randomBytes(3).toString('hex');
      email = email || `demo.manager.${suffix}@threadcraft.example`;
      password = password || `Demo#${crypto.randomBytes(8).toString('base64url')}1!`;
      generatedCredentials = true;
    }

    let tokens;
    try {
      tokens = await auth.register(email, password);
    } catch (err) {
      if (err && (err.status === 409 || err.name === 'ConflictException')) {
        tokens = await auth.login(email, password);
      } else {
        throw err;
      }
    }

    const decoded = jwt.verify(tokens.accessToken, config.jwtSecret);
    const userId = decoded.sub;

    const orgs = await db.query('SELECT * FROM user_organizations($1)', [userId]);
    let org = orgs.find((o) => o.legal_name === orgName);
    if (!org) {
      const created = await db.one('SELECT create_org($1, $2, $3) AS id', [
        userId,
        orgName,
        '27AABCT9999K1Z5',
      ]);
      org = { organization_id: created.id, legal_name: orgName };
    }

    const orgId = org.organization_id || org.id;
    const result = await seeder.seedApparelDemo(orgId, userId);

    console.log(
      JSON.stringify(
        {
          status: 'ok',
          synthetic: true,
          organizationId: orgId,
          organizationName: orgName,
          userEmail: email,
          generatedOneTimePassword: generatedCredentials ? password : '(used provided credential)',
          ...result,
        },
        null,
        2,
      ),
    );
  } finally {
    await db.onModuleDestroy();
  }
}

run().catch((err) => {
  console.error('Seed failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
