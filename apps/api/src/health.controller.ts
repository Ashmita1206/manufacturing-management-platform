import { Controller, Get } from '@nestjs/common';
import { AgentService } from './agent/agent.service';
import { TraceAiService } from './agent/traceai.service';
import { TrajectDbAnalysisService } from './agent/trajectdb-analysis.service';
import { DatabaseService } from './database/database.service';
import { KnowledgeService } from './knowledge/knowledge.service';

@Controller('health')
export class HealthController {
  constructor(
    private readonly db: DatabaseService,
    private readonly traceAi: TraceAiService,
    private readonly agentService: AgentService,
    private readonly knowledge: KnowledgeService,
    private readonly trajectDb: TrajectDbAnalysisService,
  ) {}

  @Get()
  async check() {
    const row = await this.db.one<{ ok: number; current_user: string }>('SELECT 1 AS ok, current_user');
    return {
      ok: row?.ok === 1,
      status: 'ok',
      database: 'connected',
      dbRole: row?.current_user,
      schemaCapabilities: this.db.getSchemaCapabilities(),
      modelProvider: this.agentService.getProviderConfigurationSummary(),
      qdrant: this.knowledge.getStatus(),
      traceAi: this.traceAi.getStatus(),
      trajectDb: this.trajectDb.getStatus(),
      timestamp: new Date().toISOString(),
    };
  }
}
