import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Need } from '../common/decorators/require-perm.decorator';
import { AuthGuard } from '../common/guards/auth.guard';
import { AllocateMaterialDto, CreateMaterialDto, RecordReceiptDto } from './inventory.dto';
import { InventoryService } from './inventory.service';

@Controller('organizations/:org/inventory')
@UseGuards(AuthGuard)
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('stock')
  @Need('inventory.read')
  listStock(@Param('org') orgId: string) {
    return this.inventory.listStock(orgId);
  }

  @Post('materials')
  @Need('inventory.manage')
  createMaterial(@Param('org') orgId: string, @Req() r: any, @Body() b: CreateMaterialDto) {
    return this.inventory.createMaterial(orgId, r.userId, b);
  }

  @Get('receipts')
  @Need('inventory.read')
  listReceipts(@Param('org') orgId: string) {
    return this.inventory.listReceipts(orgId);
  }

  @Post('receipts')
  @Need('inventory.manage')
  recordReceipt(@Param('org') orgId: string, @Req() r: any, @Body() b: RecordReceiptDto) {
    return this.inventory.recordReceipt(orgId, r.userId, b);
  }

  @Get('allocations')
  @Need('inventory.read')
  listAllocations(
    @Param('org') orgId: string,
    @Query('orderId', new ParseUUIDPipe({ optional: true })) orderId?: string,
  ) {
    return this.inventory.listAllocations(orgId, orderId);
  }

  @Post('allocations')
  @Need('inventory.manage')
  allocate(@Param('org') orgId: string, @Req() r: any, @Body() b: AllocateMaterialDto) {
    return this.inventory.allocateForOrder(orgId, r.userId, b, 'user');
  }

  @Get('shortages')
  @Need('inventory.read')
  listShortages(@Param('org') orgId: string) {
    return this.inventory.listShortages(orgId);
  }
}
