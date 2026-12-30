import { Module } from '@nestjs/common';
import { DemoSeedService } from './demo-seed.service';
import { OrganizationsController } from './organizations.controller';

@Module({
  controllers: [OrganizationsController],
  providers: [DemoSeedService],
  exports: [DemoSeedService],
})
export class OrganizationsModule {}
