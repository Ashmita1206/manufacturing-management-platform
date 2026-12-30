import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Need } from '../common/decorators/require-perm.decorator';
import { AuthGuard } from '../common/guards/auth.guard';
import { CreateInvoiceDto, RecordPaymentDto } from './finance.dto';
import { FinanceService } from './finance.service';

@Controller('organizations/:org/finance')
@UseGuards(AuthGuard)
export class FinanceController {
  constructor(private readonly finance: FinanceService) {}

  @Get('invoices')
  @Need('finance.read')
  listInvoices(@Param('org') orgId: string) {
    return this.finance.listInvoices(orgId);
  }

  @Post('invoices')
  @Need('finance.manage')
  createInvoice(@Param('org') orgId: string, @Req() r: any, @Body() b: CreateInvoiceDto) {
    return this.finance.createInvoice(orgId, r.userId, b);
  }

  @Patch('invoices/:invoiceId/cancel')
  @Need('finance.manage')
  cancelInvoice(
    @Param('org') orgId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Req() r: any,
  ) {
    return this.finance.cancelInvoice(orgId, r.userId, invoiceId);
  }

  @Get('payments')
  @Need('finance.read')
  listPayments(@Param('org') orgId: string) {
    return this.finance.listPayments(orgId);
  }

  @Post('payments')
  @Need('finance.manage')
  recordPayment(@Param('org') orgId: string, @Req() r: any, @Body() b: RecordPaymentDto) {
    return this.finance.recordPayment(orgId, r.userId, b, 'user');
  }

  @Get('daily-summary')
  @Need('finance.read')
  dailySummary(@Param('org') orgId: string, @Query('date') date?: string) {
    return this.finance.getDailyBusinessSummary(orgId, date);
  }
}
