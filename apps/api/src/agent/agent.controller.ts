import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Need } from '../common/decorators/require-perm.decorator';
import { AuthGuard } from '../common/guards/auth.guard';
import { DecideApprovalDto, ResumeAgentDto, RunAgentDto, RunEvalDto } from './agent.dto';
import { AgentEvalService } from './agent-eval.service';
import { AgentService } from './agent.service';
import { TraceAiService } from './traceai.service';
import { TrajectDbAnalysisService } from './trajectdb-analysis.service';

@Controller('organizations/:org/agent')
@UseGuards(AuthGuard)
export class AgentController {
  constructor(
    private readonly agentService: AgentService,
    private readonly evalService: AgentEvalService,
    private readonly traceAi: TraceAiService,
    private readonly trajectDb: TrajectDbAnalysisService,
  ) {}

  @Get('status')
  @Need('agent.run')
  getStatus() {
    return this.agentService.getProviderConfigurationSummary();
  }

  @Post('runs')
  @Need('agent.run')
  startRun(@Param('org', ParseUUIDPipe) orgId: string, @Req() r: any, @Body() dto: RunAgentDto) {
    return this.agentService.startRun(orgId, r.userId, dto);
  }

  @Get('runs')
  @Need('agent.run')
  listRuns(@Param('org', ParseUUIDPipe) orgId: string) {
    return this.agentService.listRuns(orgId);
  }

  @Get('runs/:runId')
  @Need('agent.run')
  getRun(@Param('org', ParseUUIDPipe) orgId: string, @Param('runId', ParseUUIDPipe) runId: string) {
    return this.agentService.fetchRunBundle(orgId, runId);
  }

  @Post('runs/:runId/resume')
  @Need('agent.run')
  resumeRun(
    @Param('org', ParseUUIDPipe) orgId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Req() r: any,
    @Body() dto: ResumeAgentDto,
  ) {
    return this.agentService.resumeRun(orgId, r.userId, runId, dto);
  }

  @Post('approvals/:approvalId/decide')
  @Need('agent.approve')
  decideApproval(
    @Param('org', ParseUUIDPipe) orgId: string,
    @Param('approvalId', ParseUUIDPipe) approvalId: string,
    @Req() r: any,
    @Body() dto: DecideApprovalDto,
  ) {
    return this.agentService.decideApproval(orgId, r.userId, approvalId, dto);
  }

  @Get('traces')
  @Need('agent.run')
  listTraces(@Param('org', ParseUUIDPipe) orgId: string, @Query('limit') limit?: string) {
    return this.traceAi.listOrgTraces(orgId, limit ? Number(limit) : 50);
  }

  @Post('evals/run')
  @Need('agent.run')
  runEvals(@Param('org', ParseUUIDPipe) orgId: string, @Req() r: any, @Body() dto: RunEvalDto) {
    return this.evalService.runSuite(orgId, r.userId, dto.orderNumber || 'ORD-1042', dto.mode || 'simulated_test');
  }

  @Get('trajectories')
  @Need('agent.run')
  listTrajectories(@Param('org', ParseUUIDPipe) orgId: string) {
    return this.trajectDb.listOrgTrajectories(orgId);
  }

  @Get('runs/:runId/trajectory-analysis')
  @Need('agent.run')
  analyzeRunTrajectory(@Param('org', ParseUUIDPipe) orgId: string, @Param('runId', ParseUUIDPipe) runId: string) {
    return this.agentService.getRunTrajectoryAnalysis(orgId, runId);
  }

  @Post('trajectdb/benchmark')
  @Need('agent.run')
  runTrajectBenchmark(@Param('org', ParseUUIDPipe) orgId: string) {
    return this.trajectDb.runLabelledBenchmark(orgId);
  }
}
