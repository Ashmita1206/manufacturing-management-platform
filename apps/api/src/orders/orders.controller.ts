import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Need } from '../common/decorators/require-perm.decorator';
import { AuthGuard } from '../common/guards/auth.guard';
import { CreateOrderDto, UpdateOrderDto } from './orders.dto';
import { OrdersService } from './orders.service';

@Controller('organizations/:org/orders')
@UseGuards(AuthGuard)
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @Need('orders.read')
  list(
    @Param('org') orgId: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('delayedOnly') delayedOnly?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.orders.list(orgId, {
      status: status?.trim() || undefined,
      search: search?.trim() || undefined,
      delayedOnly: delayedOnly === 'true',
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
    });
  }

  @Post()
  @Need('orders.manage')
  create(@Param('org') orgId: string, @Req() r: any, @Body() b: CreateOrderDto) {
    return this.orders.create(orgId, r.userId, b);
  }

  @Get(':orderId')
  @Need('orders.read')
  get(@Param('org') orgId: string, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return this.orders.getById(orgId, orderId);
  }

  @Patch(':orderId')
  @Need('orders.manage')
  update(
    @Param('org') orgId: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Req() r: any,
    @Body() b: UpdateOrderDto,
  ) {
    return this.orders.update(orgId, orderId, r.userId, b, 'user');
  }

  @Get(':orderId/history')
  @Need('orders.read')
  history(@Param('org') orgId: string, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return this.orders.getStatusHistory(orgId, orderId);
  }
}
