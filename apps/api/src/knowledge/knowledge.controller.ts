import { Body, Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { Need } from '../common/decorators/require-perm.decorator';
import { AuthGuard } from '../common/guards/auth.guard';
import { IngestKnowledgeDto, SearchKnowledgeDto } from './knowledge.dto';
import { KnowledgeService } from './knowledge.service';

@Controller('organizations/:org/knowledge')
@UseGuards(AuthGuard)
export class KnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  @Get('documents')
  @Need('knowledge.read')
  listDocuments(@Param('org') orgId: string) {
    return this.knowledge.listDocuments(orgId);
  }

  @Post('documents')
  @Need('knowledge.manage')
  ingest(@Param('org') orgId: string, @Req() r: any, @Body() dto: IngestKnowledgeDto) {
    return this.knowledge.ingestDocument(orgId, r.userId, dto);
  }

  @Post('seed-sops')
  @Need('knowledge.manage')
  seedDefaultSops(@Param('org') orgId: string, @Req() r: any) {
    return this.knowledge.seedDefaultSops(orgId, r.userId);
  }

  @Post('search')
  @Need('knowledge.read')
  search(@Param('org') orgId: string, @Body() dto: SearchKnowledgeDto) {
    return this.knowledge.searchSop(orgId, dto);
  }
}
