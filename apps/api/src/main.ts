import 'reflect-metadata';
import {
  BadRequestException,
  Body,
  CanActivate,
  ConflictException,
  Controller,
  ExecutionContext,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  OnModuleDestroy,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  SetMetadata,
  UnauthorizedException,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import {
  IsBoolean,
  IsEmail,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { createHash, randomBytes, scrypt as scryptCallback, scryptSync, timingSafeEqual } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { Pool, PoolClient } from 'pg';

function parsePositiveInt(raw: string | undefined, fallback: number, name: string, max = Number.MAX_SAFE_INTEGER): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) throw new Error(`${name} must be a positive integer`);
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be between 1 and ${max}`);
  }
  return value;
}

function loadConfig() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl || !/^postgres(ql)?:\/\//i.test(databaseUrl)) {
    throw new Error('DATABASE_URL must be set to a valid postgres:// or postgresql:// connection string');
  }
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret || jwtSecret.trim().length < 32) {
    throw new Error('JWT_SECRET must be at least 32 non-whitespace characters');
  }
  return {
    databaseUrl,
    jwtSecret,
    port: parsePositiveInt(process.env.PORT, 3000, 'PORT', 65535),
    rateLimit: parsePositiveInt(process.env.RATE_LIMIT, 30, 'RATE_LIMIT', 1_000_000),
    dbPoolMax: parsePositiveInt(process.env.DB_POOL_MAX, 20, 'DB_POOL_MAX', 100),
  };
}

function formatError(err: unknown): string {
  if (err instanceof AggregateError) {
    const parts = err.errors.map((e) => formatError(e)).filter(Boolean);
    return err.message || parts.join('; ') || err.name;
  }
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    return err.message || (code ? `${err.name} (${code})` : err.name);
  }
  return String(err);
}

const config = loadConfig();

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.dbPoolMax,
  connectionTimeoutMillis: 5000,
});
pool.on('error', (err) => {
  console.error('PostgreSQL pool error:', formatError(err));
});

const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];

async function tenant(org: string, sql: string, args: unknown[] = []) {
  const client: PoolClient = await pool.connect();
  let releaseErr: Error | undefined;
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.org_id',$1,true)`, [org]);
    const { rows } = await client.query(sql, args);
    await client.query('COMMIT');
    return rows;
  } catch (e: any) {
    try {
      await client.query('ROLLBACK');
    } catch (rbErr: any) {
      releaseErr = rbErr instanceof Error ? rbErr : new Error(String(rbErr));
    }
    if (e?.code === '23505') throw new ConflictException();
    if (e?.code === '23503') throw new NotFoundException();
    if (e?.code === '22P02') throw new BadRequestException();
    throw e;
  } finally {
    client.release(releaseErr);
  }
}

class Credentials {
  @IsString() @IsEmail() @MaxLength(320) email!: string;
  @IsString() @Length(10, 128) password!: string;
}

class Refresh {
  @IsString() @IsNotEmpty() @MaxLength(256) refreshToken!: string;
}

class Org {
  @IsString() @IsNotEmpty() @MaxLength(200) @Matches(/\S/) legalName!: string;
  @IsOptional() @Matches(/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/) gstin?: string;
}

class Workflow {
  @IsString() @IsNotEmpty() @MaxLength(200) @Matches(/\S/) name!: string;
}

class Stage {
  @IsString() @IsNotEmpty() @MaxLength(200) @Matches(/\S/) name!: string;
  @IsInt() @Min(1) @Max(2147483647) position!: number;
  @IsOptional() @IsBoolean() required?: boolean;
  @IsOptional() @IsBoolean() needsQc?: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const scryptAsync = (password: string, salt: string, keylen: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    scryptCallback(password, salt, keylen, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });

const DUMMY_SALT = randomBytes(16).toString('hex');
const DUMMY_HASH = `${DUMMY_SALT}:${scryptSync('dummy-password-for-timing', DUMMY_SALT, 64).toString('hex')}`;

async function hashPassword(password: string, salt = randomBytes(16).toString('hex')): Promise<string> {
  const derived = await scryptAsync(password, salt, 64);
  return `${salt}:${derived.toString('hex')}`;
}

async function verifyPassword(password: string, storedHash: string | undefined): Promise<boolean> {
  const candidate = storedHash ?? DUMMY_HASH;
  const parts = candidate.split(':');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    await scryptAsync(password, DUMMY_SALT, 64);
    return false;
  }
  const [salt, expectedHex] = parts;
  const derived = await scryptAsync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (expectedBuf.length !== derived.length) return false;
  const matched = timingSafeEqual(derived, expectedBuf);
  return Boolean(storedHash) && matched;
}

async function tokens(userId: string) {
  const refreshToken = randomBytes(32).toString('hex');
  await one('SELECT auth_issue($1,$2)', [userId, sha(refreshToken)]);
  return {
    accessToken: jwt.sign({ sub: userId }, config.jwtSecret, { algorithm: 'HS256', expiresIn: '15m' }),
    refreshToken,
  };
}

@Controller('auth')
class AuthController {
  @Post('register')
  async register(@Body() b: Credentials) {
    const email = b.email.trim().toLowerCase();
    try {
      const row = await one('SELECT auth_register($1,$2) AS id', [email, await hashPassword(b.password)]);
      return await tokens(row.id);
    } catch (e: any) {
      if (e?.code === '23505') throw new ConflictException();
      throw e;
    }
  }

  @Post('login')
  @HttpCode(200)
  async login(@Body() b: Credentials) {
    const email = b.email.trim().toLowerCase();
    const u = await one('SELECT * FROM auth_user($1)', [email]);
    const ok = await verifyPassword(b.password, u?.password_hash);
    if (!u || !ok) throw new UnauthorizedException();
    return tokens(u.id);
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(@Body() b: Refresh) {
    const row = await one('SELECT auth_consume($1) AS id', [sha(b.refreshToken)]);
    if (!row?.id) throw new UnauthorizedException();
    return tokens(row.id);
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Body() b: Refresh) {
    await one('SELECT auth_consume($1)', [sha(b.refreshToken)]);
  }
}

const Need = (p: string) => SetMetadata('perm', p);

@Injectable()
class Guard implements CanActivate {
  constructor(private reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException();
    }
    const token = authHeader.slice(7).trim();
    if (!token || /\s/.test(token)) throw new UnauthorizedException();

    let payload: jwt.JwtPayload;
    try {
      const verified = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
      if (typeof verified !== 'object' || verified === null) throw new UnauthorizedException();
      payload = verified;
    } catch {
      throw new UnauthorizedException();
    }

    if (typeof payload.sub !== 'string' || !UUID_RE.test(payload.sub) || typeof payload.exp !== 'number') {
      throw new UnauthorizedException();
    }
    req.userId = payload.sub;

    const perm = this.reflector.get<string>('perm', ctx.getHandler());
    if (!perm) return true;
    const orgId = req.params?.org;
    if (typeof orgId !== 'string' || !UUID_RE.test(orgId)) throw new ForbiddenException();
    const row = await one('SELECT member_permissions($1,$2) AS p', [req.userId, orgId]);
    if (!row?.p?.includes(perm)) throw new ForbiddenException();
    return true;
  }
}

@Controller('organizations')
@UseGuards(Guard)
class OrgController {
  @Post()
  async create(@Req() r: any, @Body() b: Org) {
    try {
      return await one('SELECT create_org($1,$2,$3) AS id', [r.userId, b.legalName.trim(), b.gstin ?? null]);
    } catch (e: any) {
      if (e?.code === '23503') throw new UnauthorizedException();
      throw e;
    }
  }

  @Get(':org/workflows')
  @Need('workflows.read')
  list(@Param('org') o: string) {
    return tenant(
      o,
      `SELECT w.id, w.name, coalesce(json_agg(s ORDER BY s.position) FILTER (WHERE s.id IS NOT NULL),'[]') AS stages
       FROM workflows w LEFT JOIN workflow_stages s ON s.workflow_id=w.id GROUP BY w.organization_id,w.id`,
    );
  }

  @Post(':org/workflows')
  @Need('workflows.manage')
  async add(@Param('org') o: string, @Body() b: Workflow) {
    return (await tenant(o, 'INSERT INTO workflows(organization_id,name) VALUES($1,$2) RETURNING id', [o, b.name.trim()]))[0];
  }

  @Post(':org/workflows/:wf/stages')
  @Need('workflows.manage')
  async stage(@Param('org') o: string, @Param('wf', ParseUUIDPipe) w: string, @Body() b: Stage) {
    return (
      await tenant(
        o,
        'INSERT INTO workflow_stages(organization_id,workflow_id,name,position,required,needs_qc) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
        [o, w, b.name.trim(), b.position, b.required ?? true, b.needsQc ?? false],
      )
    )[0];
  }
}

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: config.rateLimit }])],
  controllers: [AuthController, OrgController],
  providers: [Guard, { provide: APP_GUARD, useClass: ThrottlerGuard }],
})
class AppModule implements OnModuleDestroy {
  async onModuleDestroy() {
    await pool.end();
  }
}

(async () => {
  const r = await one(
    `SELECT
       rolsuper OR rolbypassrls OR EXISTS(
         SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND pg_has_role(current_user, tableowner, 'member')
       ) AS bad,
       to_regclass('public.users') IS NOT NULL
         AND to_regclass('public.organizations') IS NOT NULL
         AND to_regclass('public.workflows') IS NOT NULL
         AND to_regclass('public.workflow_stages') IS NOT NULL
         AND to_regclass('public.refresh_tokens') IS NOT NULL AS ready
     FROM pg_roles WHERE rolname = current_user`,
  );
  if (!r || r.bad) throw new Error('DATABASE_URL role can bypass row-level security');
  if (!r.ready) throw new Error('Database schema is not initialized; run SQL migrations first');
  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.enableShutdownHooks();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
  await app.listen(config.port);
})().catch((err) => {
  console.error('API startup failed:', formatError(err));
  process.exit(1);
});
