import { ConflictException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, scrypt as scryptCallback, scryptSync, timingSafeEqual } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { AppConfig } from '../config/env.config';
import { APP_CONFIG } from '../database/database.module';
import { DatabaseService } from '../database/database.service';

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

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private async hashPassword(password: string, salt = randomBytes(16).toString('hex')): Promise<string> {
    const derived = await scryptAsync(password, salt, 64);
    return `${salt}:${derived.toString('hex')}`;
  }

  private async verifyPassword(password: string, storedHash: string | undefined): Promise<boolean> {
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

  private async issueTokens(userId: string) {
    const refreshToken = randomBytes(32).toString('hex');
    await this.db.one('SELECT auth_issue($1,$2)', [userId, sha(refreshToken)]);
    return {
      accessToken: jwt.sign({ sub: userId }, this.config.jwtSecret, { algorithm: 'HS256', expiresIn: '15m' }),
      refreshToken,
    };
  }

  async register(emailRaw: string, password: string) {
    const email = emailRaw.trim().toLowerCase();
    try {
      const row = await this.db.one<{ id: string }>('SELECT auth_register($1,$2) AS id', [
        email,
        await this.hashPassword(password),
      ]);
      if (!row) throw new Error('auth_register failed');
      return await this.issueTokens(row.id);
    } catch (e: any) {
      if (e?.code === '23505') throw new ConflictException();
      throw e;
    }
  }

  async login(emailRaw: string, password: string) {
    const email = emailRaw.trim().toLowerCase();
    const u = await this.db.one<{ id: string; password_hash: string }>('SELECT * FROM auth_user($1)', [email]);
    const ok = await this.verifyPassword(password, u?.password_hash);
    if (!u || !ok) throw new UnauthorizedException();
    return this.issueTokens(u.id);
  }

  async refresh(refreshToken: string) {
    const row = await this.db.one<{ id: string }>('SELECT auth_consume($1) AS id', [sha(refreshToken)]);
    if (!row?.id) throw new UnauthorizedException();
    return this.issueTokens(row.id);
  }

  async logout(refreshToken: string): Promise<void> {
    await this.db.one('SELECT auth_consume($1)', [sha(refreshToken)]);
  }

  async getMe(userId: string) {
    const user = await this.db.one<{ id: string; email: string }>('SELECT * FROM auth_user_by_id($1)', [userId]);
    if (!user) throw new UnauthorizedException();
    const organizations = await this.db.query('SELECT * FROM user_organizations($1)', [userId]);
    return { user, organizations };
  }
}
