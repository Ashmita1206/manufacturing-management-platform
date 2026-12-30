import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { Need } from '../common/decorators/require-perm.decorator';
import { AuthGuard } from '../common/guards/auth.guard';
import { AuditService } from './audit.service';

@Controller('organizations/:org/audit-logs')
@UseGuards(AuthGuard)
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @Need('audit.read')
  list(
    @Param('org') orgId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.audit.list(
      orgId,
      limit ? Number(limit) || 100 : 100,
      offset ? Number(offset) || 0 : 0,
    );
  }
}
