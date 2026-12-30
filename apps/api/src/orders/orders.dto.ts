import { Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class OrderItemInputDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  @Matches(/\S/)
  sku!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  @Matches(/\S/)
  styleName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  size?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  color?: string;

  @IsInt()
  @Min(1)
  @Max(10000000)
  quantity!: number;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  unitOfMeasurement?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  notes?: string;
}

export class CreateOrderDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  @Matches(/^[A-Za-z0-9_-]+$/)
  orderNumber!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  @Matches(/\S/)
  buyerName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  buyerReference?: string;

  @IsOptional()
  @IsDateString()
  orderDate?: string;

  @IsOptional()
  @IsDateString()
  expectedDeliveryDate?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  @Matches(/\S/)
  productDescription!: string;

  @IsInt()
  @Min(1)
  @Max(10000000)
  quantity!: number;

  @IsOptional()
  @IsIn(['low', 'normal', 'high', 'urgent'])
  priority?: 'low' | 'normal' | 'high' | 'urgent';

  @IsOptional()
  @IsUUID()
  workflowId?: string;

  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000000000)
  totalAmount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  @Matches(/^[A-Z]{3}$/)
  currency?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OrderItemInputDto)
  items?: OrderItemInputDto[];
}

export class UpdateOrderDto {
  @IsOptional()
  @IsDateString()
  expectedDeliveryDate?: string;

  @IsOptional()
  @IsIn(['low', 'normal', 'high', 'urgent'])
  priority?: 'low' | 'normal' | 'high' | 'urgent';

  @IsOptional()
  @IsIn(['received', 'material_pending', 'in_production', 'qc_hold', 'ready_for_dispatch', 'dispatched', 'delayed', 'cancelled'])
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000000000)
  totalAmount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  @Matches(/^[A-Z]{3}$/)
  currency?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}
