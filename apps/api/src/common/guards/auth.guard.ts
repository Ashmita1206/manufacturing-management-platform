import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as jwt from 'jsonwebtoken';
import { AppConfig } from '../../config/env.config';
import { APP_CONFIG } from '../../database/database.module';
import { DatabaseService } from '../../database/database.service';
import { PERM_KEY } from '../decorators/require-perm.decorator';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly db: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException();
    }
    const token = authHeader.slice(7).trim();
    if (!token || /\s/.test(token)) {
      throw new UnauthorizedException();
    }

    let payload: jwt.JwtPayload;
    try {
      const verified = jwt.verify(token, this.config.jwtSecret, { algorithms: ['HS256'] });
      if (typeof verified !== 'object' || verified === null) throw new UnauthorizedException();
      payload = verified;
    } catch {
      throw new UnauthorizedException();
    }

    if (typeof payload.sub !== 'string' || !UUID_RE.test(payload.sub) || typeof payload.exp !== 'number') {
      throw new UnauthorizedException();
    }
    req.userId = payload.sub;

    const perm = this.reflector.get<string>(PERM_KEY, ctx.getHandler());
    if (!perm) return true;

    const orgId = req.params?.org;
    if (typeof orgId !== 'string' || !UUID_RE.test(orgId)) {
      throw new ForbiddenException();
    }

    const row = await this.db.one<{ p: string[] | null }>('SELECT member_permissions($1,$2) AS p', [
      req.userId,
      orgId,
    ]);
    if (!row?.p?.includes(perm)) {
      throw new ForbiddenException();
    }
    req.orgId = orgId;
    return true;
  }
}
