import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AgentModule } from './agent/agent.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { AppConfig } from './config/env.config';
import { APP_CONFIG, DatabaseModule } from './database/database.module';
import { FinanceModule } from './finance/finance.module';
import { HealthController } from './health.controller';
import { InventoryModule } from './inventory/inventory.module';
import { KnowledgeModule } from './knowledge/knowledge.module';
import { OrdersModule } from './orders/orders.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { ProductionModule } from './production/production.module';
import { QualityModule } from './quality/quality.module';
import { WorkflowsModule } from './workflows/workflows.module';

@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => [
        {
          ttl: 60_000,
          limit: config.rateLimit,
        },
      ],
    }),
    DatabaseModule,
    AuditModule,
    AuthModule,
    OrganizationsModule,
    WorkflowsModule,
    OrdersModule,
    InventoryModule,
    ProductionModule,
    QualityModule,
    FinanceModule,
    KnowledgeModule,
    AgentModule,
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
