import { Module } from '@nestjs/common';
import { DemoSeedService } from './demo-seed.service';
import { OnboardingService } from './onboarding.service';
import { OrganizationsController } from './organizations.controller';

@Module({
  controllers: [OrganizationsController],
  providers: [DemoSeedService, OnboardingService],
  exports: [DemoSeedService, OnboardingService],
})
export class OrganizationsModule {}
