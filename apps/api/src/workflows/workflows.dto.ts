import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

// Backward-compatible legacy DTOs (used by /organizations/:org/workflows)
export class LegacyWorkflowDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @Matches(/\S/)
  name!: string;
}

export class LegacyStageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @Matches(/\S/)
  name!: string;

  @IsInt()
  @Min(1)
  @Max(2147483647)
  position!: number;

  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @IsOptional()
  @IsBoolean()
  needsQc?: boolean;
}

// Configurable manufacturing workflows (/organizations/:org/production-workflows)
export class ProductionStageInputDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  @Matches(/\S/)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @Matches(/^[A-Za-z0-9_-]+$/)
  code!: string;

  @IsInt()
  @Min(1)
  @Max(2147483647)
  position!: number;

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @IsOptional()
  @IsBoolean()
  needsQc?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(8760)
  slaHours?: number;
}

export class CreateProductionWorkflowDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @Matches(/\S/)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  industry?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductionStageInputDto)
  stages?: ProductionStageInputDto[];
}

export class UpdateProductionStageDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  @Matches(/\S/)
  name?: string;

  @IsOptional()
  @IsUUID()
  departmentId?: string | null;

  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @IsOptional()
  @IsBoolean()
  needsQc?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(8760)
  slaHours?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class ReorderStagesDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('all', { each: true })
  stageIds!: string[];
}

export class CreateStageDependencyDto {
  @IsUUID()
  stageId!: string;

  @IsUUID()
  dependsOnStageId!: string;

  @IsOptional()
  @IsIn(['finish_to_start', 'qc_gate'])
  dependencyType?: 'finish_to_start' | 'qc_gate';
}
