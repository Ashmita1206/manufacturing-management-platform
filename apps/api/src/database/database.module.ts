import { DynamicModule, Global, Module } from '@nestjs/common';
import { AppConfig, loadConfig } from '../config/env.config';
import { DatabaseService } from './database.service';

export const APP_CONFIG = 'APP_CONFIG';

@Global()
@Module({
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: () => loadConfig(),
    },
    {
      provide: DatabaseService,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => new DatabaseService(config),
    },
  ],
  exports: [DatabaseService, APP_CONFIG],
})
export class DatabaseModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: DatabaseModule,
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG, DatabaseService],
    };
  }
}
