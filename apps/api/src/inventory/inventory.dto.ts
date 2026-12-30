import { IsDateString, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

export class CreateMaterialDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  @Matches(/^[A-Za-z0-9_-]+$/)
  sku!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  @Matches(/\S/)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  unitOfMeasurement?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  reorderLevel?: number;

  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  initialAvailableQuantity?: number;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  defaultSupplierName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  defaultSupplierContact?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  leadTimeDays?: number;
}

export class RecordReceiptDto {
  @IsUUID()
  materialId!: string;

  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  @Matches(/^[A-Za-z0-9_-]+$/)
  receiptNumber!: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  supplierReference?: string;

  @IsNumber()
  @Min(0)
  expectedQuantity!: number;

  @IsNumber()
  @Min(0)
  receivedQuantity!: number;

  @IsOptional()
  @IsDateString()
  expectedDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class AllocateMaterialDto {
  @IsUUID()
  orderId!: string;

  @IsUUID()
  materialId!: string;

  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsNumber()
  @Min(0.01)
  requiredQuantity!: number;
}
