import { IsDateString, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

export class CreateInvoiceDto {
  @IsOptional()
  @IsUUID()
  orderId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @Matches(/^[A-Za-z0-9_-]+$/)
  invoiceNumber!: string;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/)
  currency?: string;

  @IsNumber()
  @Min(0)
  @Max(1_000_000_000)
  subtotalAmount!: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1_000_000_000)
  taxAmount?: number;

  @IsOptional()
  @IsIn(['draft', 'issued'])
  status?: 'draft' | 'issued';

  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class RecordPaymentDto {
  @IsUUID()
  invoiceId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  @Matches(/^[A-Za-z0-9_-]+$/)
  paymentReference!: string;

  @IsNumber()
  @Min(0.01)
  @Max(1_000_000_000)
  amount!: number;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/)
  currency?: string;

  @IsOptional()
  @IsIn(['bank_transfer', 'upi', 'card', 'lc', 'cash', 'other'])
  paymentMethod?: 'bank_transfer' | 'upi' | 'card' | 'lc' | 'cash' | 'other';

  @IsOptional()
  @IsDateString()
  receivedAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  idempotencyKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}
