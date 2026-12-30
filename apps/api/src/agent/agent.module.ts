import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module';
import { InventoryModule } from '../inventory/inventory.module';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { OrdersModule } from '../orders/orders.module';
import { ProductionModule } from '../production/production.module';
import { QualityModule } from '../quality/quality.module';
import { AgentController } from './agent.controller';
import { AgentEvalService } from './agent-eval.service';
import { AgentToolsService } from './agent-tools.service';
import { AgentService } from './agent.service';
import { OmegaPgStoreService } from './omega-pg-store.service';
import { TraceAiService } from './traceai.service';
import { TrajectDbAnalysisService } from './trajectdb-analysis.service';

@Module({
  imports: [OrdersModule, InventoryModule, ProductionModule, QualityModule, FinanceModule, KnowledgeModule],
  controllers: [AgentController],
  providers: [TraceAiService, OmegaPgStoreService, TrajectDbAnalysisService, AgentToolsService, AgentService, AgentEvalService],
  exports: [AgentService, TraceAiService, TrajectDbAnalysisService],
})
export class AgentModule {}
