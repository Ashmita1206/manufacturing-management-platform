import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { Need } from '../common/decorators/require-perm.decorator';
import { AuthGuard } from '../common/guards/auth.guard';
import { AdvanceStageDto, CreateAssignmentDto, StartBatchDto, UpdateStageProgressDto } from './production.dto';
import { ProductionService } from './production.service';

@Controller('organizations/:org/production')
@UseGuards(AuthGuard)
export class ProductionController {
  constructor(private readonly production: ProductionService) {}

  @Get('batches')
  @Need('production.read')
  listBatches(@Param('org') orgId: string) {
    return this.production.listBatches(orgId);
  }

  @Post('batches')
  @Need('production.manage')
  startBatch(@Param('org') orgId: string, @Req() r: any, @Body() b: StartBatchDto) {
    return this.production.startBatch(orgId, r.userId, b);
  }

  @Get('batches/:batchId')
  @Need('production.read')
  getBatch(@Param('org') orgId: string, @Param('batchId', ParseUUIDPipe) batchId: string) {
    return this.production.getBatchProgress(orgId, batchId);
  }

  @Post('batches/:batchId/advance')
  @Need('production.manage')
  advanceBatch(
    @Param('org') orgId: string,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Req() r: any,
    @Body() b: AdvanceStageDto,
  ) {
    return this.production.advanceToNextStage(orgId, batchId, r.userId, b, 'user');
  }

  @Post('stages/:stageInstanceId/progress')
  @Need('production.manage')
  updateStageProgress(
    @Param('org') orgId: string,
    @Param('stageInstanceId', ParseUUIDPipe) stageInstanceId: string,
    @Req() r: any,
    @Body() b: UpdateStageProgressDto,
  ) {
    return this.production.updateStageProgress(orgId, stageInstanceId, r.userId, b, 'user');
  }

  @Post('stages/:stageInstanceId/assignments')
  @Need('production.manage')
  assignStage(
    @Param('org') orgId: string,
    @Param('stageInstanceId', ParseUUIDPipe) stageInstanceId: string,
    @Req() r: any,
    @Body() b: CreateAssignmentDto,
  ) {
    return this.production.assignStage(orgId, stageInstanceId, r.userId, b, 'user');
  }

  @Get('delayed-stages')
  @Need('production.read')
  listDelayedStages(@Param('org') orgId: string) {
    return this.production.listDelayedStages(orgId);
  }
}
