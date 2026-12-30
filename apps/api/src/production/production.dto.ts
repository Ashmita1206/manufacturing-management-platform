import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

export class StartBatchDto {
  @IsUUID()
  orderId!: string;

  @IsOptional()
  @IsUUID()
  workflowId?: string;

  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  @Matches(/^[A-Za-z0-9_-]+$/)
  batchNumber?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10000000)
  plannedQuantity?: number;
}

export class UpdateStageProgressDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000000)
  completedDelta?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000000)
  rejectedDelta?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000000)
  reworkDelta?: number;

  @IsOptional()
  @IsIn(['pending', 'in_progress', 'paused', 'delayed', 'rework', 'completed', 'skipped'])
  status?: 'pending' | 'in_progress' | 'paused' | 'delayed' | 'rework' | 'completed' | 'skipped';

  @IsOptional()
  @IsString()
  @MaxLength(300)
  delayReason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  idempotencyKey?: string;
}

export class AdvanceStageDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  idempotencyKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class CreateAssignmentDto {
  @IsUUID()
  departmentId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  workerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  workerCode?: string;

  @IsInt()
  @Min(1)
  @Max(10000000)
  assignedQuantity!: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  shiftName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  notes?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  idempotencyKey?: string;
}
