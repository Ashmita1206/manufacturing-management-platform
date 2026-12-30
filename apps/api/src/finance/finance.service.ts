import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { DatabaseService } from '../database/database.service';
import { CreateInvoiceDto, RecordPaymentDto } from './finance.dto';

export interface DailyBusinessSummary {
  reportingDateIst: string;
  timezone: 'Asia/Kolkata';
  generatedAt: string;
  source: 'postgresql_rls';
  ledgerInitialized: boolean;
  orders: {
    createdTodayCount: number;
    ordersWithPriceCount: number;
    ordersMissingPriceCount: number;
    ordersTotalValue: number | null;
    delayedCount: number;
    atRiskCount: number;
  };
  financial: {
    currency: string;
    invoicedCountToday: number | null;
    invoicedAmountToday: number | null;
    paymentsReceivedTodayCount: number | null;
    paymentsReceivedTodayAmount: number | null;
    totalActiveInvoicedAmount: number | null;
    totalCollectedRevenueAllTime: number | null;
    totalOutstandingBalance: number | null;
  };
  quality: {
    checksTodayCount: number;
    unitsInspectedToday: number;
    unitsPassedToday: number;
    unitsReworkToday: number;
    unitsRejectedToday: number;
    openQualityIssues: number;
  };
  unavailableMetrics: string[];
}

@Injectable()
export class FinanceService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  private assertLedgerAvailable() {
    if (!this.db.getSchemaCapabilities().hasFinancialLedger) {
      throw new ServiceUnavailableException(
        'Invoice and payment ledger is not initialized yet. Apply migration 0004_financial_and_knowledge using DATABASE_ADMIN_URL.',
      );
    }
  }

  async listInvoices(orgId: string) {
    this.assertLedgerAvailable();
    return this.db.tenant(
      orgId,
      `SELECT i.*,
              o.order_number,
              o.buyer_name,
              COALESCE((
                SELECT sum(pt.amount)
                FROM payment_transactions pt
                WHERE pt.organization_id = i.organization_id AND pt.invoice_id = i.id AND pt.status = 'completed'
              ), 0)::numeric AS paid_amount
       FROM invoices i
       LEFT JOIN orders o ON o.organization_id = i.organization_id AND o.id = i.order_id
       ORDER BY i.created_at DESC`,
    );
  }

  async createInvoice(orgId: string, userId: string, b: CreateInvoiceDto) {
    this.assertLedgerAvailable();
    return this.db.withTenantTx(orgId, async (client) => {
      let currency = b.currency?.trim().toUpperCase() || 'INR';
      if (b.orderId) {
        const order = (
          await client.query(`SELECT id, currency FROM orders WHERE organization_id = $1 AND id = $2`, [
            orgId,
            b.orderId,
          ])
        ).rows[0];
        if (!order) throw new NotFoundException('Linked order not found');
        if (!b.currency && order.currency) currency = order.currency;
      }

      const tax = Number(b.taxAmount ?? 0);
      const subtotal = Number(b.subtotalAmount);
      const total = Number((subtotal + tax).toFixed(2));
      const status = b.status ?? 'issued';

      const invoice = (
        await client.query(
          `INSERT INTO invoices (
             organization_id, order_id, invoice_number, currency,
             subtotal_amount, tax_amount, total_amount, status, issued_at, due_date, notes, created_by_user_id
           ) VALUES (
             $1, $2, $3, $4,
             $5, $6, $7, $8,
             CASE WHEN $8::text = 'issued' THEN now() ELSE NULL END,
             $9::date, $10, $11
           ) RETURNING *`,
          [
            orgId,
            b.orderId ?? null,
            b.invoiceNumber.trim().toUpperCase(),
            currency,
            subtotal,
            tax,
            total,
            status,
            b.dueDate ?? null,
            b.notes?.trim() ?? null,
            userId,
          ],
        )
      ).rows[0];

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: userId,
        action: 'invoice.created',
        resourceType: 'invoice',
        resourceId: invoice.id,
        status: 'success',
        details: { invoiceNumber: invoice.invoice_number, totalAmount: total, currency, status },
      });

      return invoice;
    });
  }

  async cancelInvoice(orgId: string, userId: string, invoiceId: string) {
    this.assertLedgerAvailable();
    return this.db.withTenantTx(orgId, async (client) => {
      const inv = (
        await client.query(`SELECT * FROM invoices WHERE organization_id = $1 AND id = $2 FOR UPDATE`, [
          orgId,
          invoiceId,
        ])
      ).rows[0];
      if (!inv) throw new NotFoundException('Invoice not found');

      const paidRow = (
        await client.query<{ paid: string }>(
          `SELECT COALESCE(sum(amount), 0)::numeric AS paid
           FROM payment_transactions
           WHERE organization_id = $1 AND invoice_id = $2 AND status = 'completed'`,
          [orgId, invoiceId],
        )
      ).rows[0];
      if (Number(paidRow?.paid ?? 0) > 0) {
        throw new BadRequestException('Cannot cancel an invoice that already has completed payments');
      }

      const updated = (
        await client.query(
          `UPDATE invoices SET status = 'cancelled', updated_at = now()
           WHERE organization_id = $1 AND id = $2 RETURNING *`,
          [orgId, invoiceId],
        )
      ).rows[0];

      await this.audit.logInTx(client, orgId, {
        actorType: 'user',
        actorUserId: userId,
        action: 'invoice.cancelled',
        resourceType: 'invoice',
        resourceId: invoiceId,
        status: 'success',
        details: { invoiceNumber: inv.invoice_number },
      });

      return updated;
    });
  }

  async listPayments(orgId: string) {
    this.assertLedgerAvailable();
    return this.db.tenant(
      orgId,
      `SELECT pt.*, i.invoice_number, i.total_amount AS invoice_total_amount, o.order_number
       FROM payment_transactions pt
       JOIN invoices i ON i.organization_id = pt.organization_id AND i.id = pt.invoice_id
       LEFT JOIN orders o ON o.organization_id = pt.organization_id AND o.id = pt.order_id
       ORDER BY pt.received_at DESC`,
    );
  }

  async recordPayment(
    orgId: string,
    userId: string,
    b: RecordPaymentDto,
    source: 'user' | 'agent' = 'user',
    agentRunId?: string,
  ) {
    this.assertLedgerAvailable();
    return this.db.withTenantTx(orgId, async (client) => {
      if (b.idempotencyKey) {
        const existingByKey = (
          await client.query(
            `SELECT * FROM payment_transactions WHERE organization_id = $1 AND idempotency_key = $2`,
            [orgId, b.idempotencyKey],
          )
        ).rows[0];
        if (existingByKey) {
          return { idempotentReuse: true, payment: existingByKey };
        }
      }

      const invoice = (
        await client.query(`SELECT * FROM invoices WHERE organization_id = $1 AND id = $2 FOR UPDATE`, [
          orgId,
          b.invoiceId,
        ])
      ).rows[0];
      if (!invoice) throw new NotFoundException('Invoice not found');
      if (['cancelled', 'void', 'draft'].includes(invoice.status)) {
        throw new BadRequestException(`Cannot record payment against ${invoice.status} invoice ${invoice.invoice_number}`);
      }

      const currency = b.currency?.trim().toUpperCase() || invoice.currency || 'INR';
      if (currency !== invoice.currency) {
        throw new BadRequestException(`Payment currency ${currency} does not match invoice currency ${invoice.currency}`);
      }

      const paidRow = (
        await client.query<{ paid: string }>(
          `SELECT COALESCE(sum(amount), 0)::numeric AS paid
           FROM payment_transactions
           WHERE organization_id = $1 AND invoice_id = $2 AND status = 'completed'`,
          [orgId, invoice.id],
        )
      ).rows[0];
      const alreadyPaid = Number(paidRow?.paid ?? 0);
      const invoiceTotal = Number(invoice.total_amount);
      const remaining = Number((invoiceTotal - alreadyPaid).toFixed(2));
      const amount = Number(b.amount);

      if (amount > remaining) {
        throw new BadRequestException(
          `Payment amount (${amount}) exceeds remaining unpaid invoice balance (${remaining})`,
        );
      }

      const payment = (
        await client.query(
          `INSERT INTO payment_transactions (
             organization_id, invoice_id, order_id, payment_reference, amount, currency,
             payment_method, status, received_at, idempotency_key, notes, recorded_by_user_id
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, 'completed', COALESCE($8::timestamptz, now()), $9, $10, $11
           ) RETURNING *`,
          [
            orgId,
            invoice.id,
            invoice.order_id ?? null,
            b.paymentReference.trim().toUpperCase(),
            amount,
            currency,
            b.paymentMethod ?? 'bank_transfer',
            b.receivedAt ?? null,
            b.idempotencyKey ?? null,
            b.notes?.trim() ?? null,
            userId,
          ],
        )
      ).rows[0];

      const nextPaid = Number((alreadyPaid + amount).toFixed(2));
      const nextInvStatus = nextPaid >= invoiceTotal ? 'paid' : 'partially_paid';
      const updatedInvoice = (
        await client.query(
          `UPDATE invoices SET status = $3, updated_at = now()
           WHERE organization_id = $1 AND id = $2 RETURNING *`,
          [orgId, invoice.id, nextInvStatus],
        )
      ).rows[0];

      await this.audit.logInTx(client, orgId, {
        actorType: source,
        actorUserId: userId,
        agentRunId: agentRunId ?? null,
        action: 'payment.recorded',
        resourceType: 'payment_transaction',
        resourceId: payment.id,
        status: 'success',
        details: {
          invoiceNumber: invoice.invoice_number,
          paymentReference: payment.payment_reference,
          amount,
          currency,
          invoiceStatusAfter: nextInvStatus,
        },
      });

      return { idempotentReuse: false, payment, invoice: updatedInvoice };
    });
  }

  async getDailyBusinessSummary(
    orgId: string,
    targetDateIst?: string,
    permissions?: { canReadOrders: boolean; canReadFinance: boolean; canReadQuality: boolean },
  ): Promise<DailyBusinessSummary> {
    const perms = permissions ?? { canReadOrders: true, canReadFinance: true, canReadQuality: true };
    const caps = this.db.getSchemaCapabilities();

    return this.db.withTenantTx(orgId, async (client) => {
      const dateRow = (
        await client.query<{ d: string }>(
          targetDateIst
            ? `SELECT $1::date::text AS d`
            : `SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS d`,
          targetDateIst ? [targetDateIst] : [],
        )
      ).rows[0];
      const reportingDate = dateRow.d;

      const unavailableMetrics: string[] = [];

      // Orders summary strictly bounded to Asia/Kolkata calendar day
      let ordersSummary = {
        createdTodayCount: 0,
        ordersWithPriceCount: 0,
        ordersMissingPriceCount: 0,
        ordersTotalValue: null as number | null,
        delayedCount: 0,
        atRiskCount: 0,
      };
      if (perms.canReadOrders) {
        const oRow = (
          await client.query(
            caps.hasFinancialLedger
              ? `SELECT
                   count(*) FILTER (
                     WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                       AND created_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
                   )::int AS created_today,
                   count(*) FILTER (
                     WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                       AND created_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
                       AND total_amount IS NOT NULL
                   )::int AS priced_today,
                   count(*) FILTER (
                     WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                       AND created_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
                       AND total_amount IS NULL
                   )::int AS unpriced_today,
                   sum(total_amount) FILTER (
                     WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                       AND created_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
                   )::numeric AS value_today,
                   count(*) FILTER (
                     WHERE status = 'delayed'
                        OR (expected_delivery_date IS NOT NULL AND expected_delivery_date < $1::date AND status NOT IN ('dispatched', 'cancelled'))
                   )::int AS delayed_cnt,
                   count(*) FILTER (
                     WHERE status IN ('material_pending', 'qc_hold')
                        OR (expected_delivery_date IS NOT NULL AND expected_delivery_date <= ($1::date + 2) AND status NOT IN ('dispatched', 'cancelled', 'delayed'))
                   )::int AS risk_cnt
                 FROM orders`
              : `SELECT
                   count(*) FILTER (
                     WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                       AND created_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
                   )::int AS created_today,
                   0::int AS priced_today,
                   count(*) FILTER (
                     WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                       AND created_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
                   )::int AS unpriced_today,
                   NULL::numeric AS value_today,
                   count(*) FILTER (
                     WHERE status = 'delayed'
                        OR (expected_delivery_date IS NOT NULL AND expected_delivery_date < $1::date AND status NOT IN ('dispatched', 'cancelled'))
                   )::int AS delayed_cnt,
                   count(*) FILTER (
                     WHERE status IN ('material_pending', 'qc_hold')
                        OR (expected_delivery_date IS NOT NULL AND expected_delivery_date <= ($1::date + 2) AND status NOT IN ('dispatched', 'cancelled', 'delayed'))
                   )::int AS risk_cnt
                 FROM orders`,
            [reportingDate],
          )
        ).rows[0];
        const createdToday = Number(oRow?.created_today ?? 0);
        const pricedToday = Number(oRow?.priced_today ?? 0);
        const unpricedToday = Number(oRow?.unpriced_today ?? 0);
        if (unpricedToday > 0) {
          unavailableMetrics.push(
            `${unpricedToday} order(s) created on ${reportingDate} (Asia/Kolkata) do not have order pricing (total_amount is NULL).`,
          );
        }
        ordersSummary = {
          createdTodayCount: createdToday,
          ordersWithPriceCount: pricedToday,
          ordersMissingPriceCount: unpricedToday,
          ordersTotalValue: oRow?.value_today !== null && oRow?.value_today !== undefined ? Number(oRow.value_today) : null,
          delayedCount: Number(oRow?.delayed_cnt ?? 0),
          atRiskCount: Number(oRow?.risk_cnt ?? 0),
        };
      } else {
        unavailableMetrics.push('Caller lacks orders.read permission.');
      }

      // Quality summary for Asia/Kolkata date
      let qualitySummary = {
        checksTodayCount: 0,
        unitsInspectedToday: 0,
        unitsPassedToday: 0,
        unitsReworkToday: 0,
        unitsRejectedToday: 0,
        openQualityIssues: 0,
      };
      if (perms.canReadQuality) {
        const qRow = (
          await client.query(
            `SELECT
               count(*) FILTER (
                 WHERE checked_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                   AND checked_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
               )::int AS checks_today,
               COALESCE(sum(inspected_quantity) FILTER (
                 WHERE checked_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                   AND checked_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
               ), 0)::int AS inspected_today,
               COALESCE(sum(passed_quantity) FILTER (
                 WHERE checked_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                   AND checked_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
               ), 0)::int AS passed_today,
               COALESCE(sum(rework_quantity) FILTER (
                 WHERE checked_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                   AND checked_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
               ), 0)::int AS rework_today,
               COALESCE(sum(rejected_quantity) FILTER (
                 WHERE checked_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                   AND checked_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
               ), 0)::int AS rejected_today,
               count(*) FILTER (WHERE status IN ('rework_required', 'rejected'))::int AS open_issues
             FROM quality_checks`,
            [reportingDate],
          )
        ).rows[0];
        qualitySummary = {
          checksTodayCount: Number(qRow?.checks_today ?? 0),
          unitsInspectedToday: Number(qRow?.inspected_today ?? 0),
          unitsPassedToday: Number(qRow?.passed_today ?? 0),
          unitsReworkToday: Number(qRow?.rework_today ?? 0),
          unitsRejectedToday: Number(qRow?.rejected_today ?? 0),
          openQualityIssues: Number(qRow?.open_issues ?? 0),
        };
      } else {
        unavailableMetrics.push('Caller lacks quality.read permission.');
      }

      // Financial ledger summary (NEVER infer collected revenue from orders!)
      let financialSummary: DailyBusinessSummary['financial'] = {
        currency: 'INR',
        invoicedCountToday: null,
        invoicedAmountToday: null,
        paymentsReceivedTodayCount: null,
        paymentsReceivedTodayAmount: null,
        totalActiveInvoicedAmount: null,
        totalCollectedRevenueAllTime: null,
        totalOutstandingBalance: null,
      };

      if (!perms.canReadFinance) {
        unavailableMetrics.push('Caller lacks finance.read permission.');
      } else if (!caps.hasFinancialLedger) {
        unavailableMetrics.push(
          'Invoice and payment transaction ledger (migration 0004_financial_and_knowledge) has not been applied; invoiced revenue, collected revenue, and outstanding balance are unavailable.',
        );
      } else {
        const invRow = (
          await client.query(
            `SELECT
               count(*) FILTER (
                 WHERE status IN ('issued', 'partially_paid', 'paid')
                   AND issued_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                   AND issued_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
               )::int AS inv_cnt_today,
               COALESCE(sum(total_amount) FILTER (
                 WHERE status IN ('issued', 'partially_paid', 'paid')
                   AND issued_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                   AND issued_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
               ), 0)::numeric AS inv_amt_today,
               COALESCE(sum(total_amount) FILTER (WHERE status IN ('issued', 'partially_paid', 'paid')), 0)::numeric AS total_invoiced,
               COALESCE(max(currency), 'INR') AS currency
             FROM invoices`,
            [reportingDate],
          )
        ).rows[0];

        const payRow = (
          await client.query(
            `SELECT
               count(*) FILTER (
                 WHERE pt.status = 'completed'
                   AND i.status IN ('issued', 'partially_paid', 'paid')
                   AND pt.received_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                   AND pt.received_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
               )::int AS pay_cnt_today,
               COALESCE(sum(pt.amount) FILTER (
                 WHERE pt.status = 'completed'
                   AND i.status IN ('issued', 'partially_paid', 'paid')
                   AND pt.received_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                   AND pt.received_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')
               ), 0)::numeric AS pay_amt_today,
               COALESCE(sum(pt.amount) FILTER (
                 WHERE pt.status = 'completed'
                   AND i.status IN ('issued', 'partially_paid', 'paid')
               ), 0)::numeric AS total_collected
             FROM payment_transactions pt
             JOIN invoices i ON i.organization_id = pt.organization_id AND i.id = pt.invoice_id`,
            [reportingDate],
          )
        ).rows[0];

        const totalInvoiced = Number(invRow?.total_invoiced ?? 0);
        const totalCollected = Number(payRow?.total_collected ?? 0);
        const outstanding = Math.max(0, Number((totalInvoiced - totalCollected).toFixed(2)));

        if (totalInvoiced === 0) {
          unavailableMetrics.push('No issued invoices recorded in the financial ledger.');
        }

        financialSummary = {
          currency: String(invRow?.currency ?? 'INR'),
          invoicedCountToday: Number(invRow?.inv_cnt_today ?? 0),
          invoicedAmountToday: Number(invRow?.inv_amt_today ?? 0),
          paymentsReceivedTodayCount: Number(payRow?.pay_cnt_today ?? 0),
          paymentsReceivedTodayAmount: Number(payRow?.pay_amt_today ?? 0),
          totalActiveInvoicedAmount: totalInvoiced,
          totalCollectedRevenueAllTime: totalCollected,
          totalOutstandingBalance: outstanding,
        };
      }

      return {
        reportingDateIst: reportingDate,
        timezone: 'Asia/Kolkata',
        generatedAt: new Date().toISOString(),
        source: 'postgresql_rls',
        ledgerInitialized: caps.hasFinancialLedger,
        orders: ordersSummary,
        financial: financialSummary,
        quality: qualitySummary,
        unavailableMetrics,
      };
    });
  }
}
