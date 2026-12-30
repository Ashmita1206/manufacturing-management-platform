import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { Need } from '../common/decorators/require-perm.decorator';
import { AuthGuard } from '../common/guards/auth.guard';
import { CreateQualityCheckDto, DecideQualityCheckDto } from './quality.dto';
import { QualityService } from './quality.service';

@Controller('organizations/:org/quality-checks')
@UseGuards(AuthGuard)
export class QualityController {
  constructor(private readonly quality: QualityService) {}

  @Get()
  @Need('quality.read')
  list(@Param('org') orgId: string) {
    return this.quality.list(orgId);
  }

  @Post()
  @Need('quality.manage')
  record(@Param('org') orgId: string, @Req() r: any, @Body() b: CreateQualityCheckDto) {
    return this.quality.recordCheck(orgId, r.userId, b);
  }

  @Patch(':checkId/decision')
  @Need('quality.manage')
  decide(
    @Param('org') orgId: string,
    @Param('checkId', ParseUUIDPipe) checkId: string,
    @Req() r: any,
    @Body() b: DecideQualityCheckDto,
  ) {
    return this.quality.decideCheck(orgId, checkId, r.userId, b);
  }
}
