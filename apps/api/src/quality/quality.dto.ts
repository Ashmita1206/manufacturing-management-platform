import { Type } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export class DefectInputDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @Matches(/^[A-Za-z0-9_-]+$/)
  defectCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  @Matches(/\S/)
  description!: string;

  @IsIn(['minor', 'major', 'critical'])
  severity!: 'minor' | 'major' | 'critical';

  @IsInt()
  @Min(1)
  @Max(10000000)
  quantity!: number;
}

export class CheckResultInputDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  @Matches(/\S/)
  criterion!: string;

  @IsIn(['pass', 'fail', 'warn'])
  result!: 'pass' | 'fail' | 'warn';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  measuredValue?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  notes?: string;
}

export class CreateQualityCheckDto {
  @IsUUID()
  stageInstanceId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  @Matches(/\S/)
  inspectorName!: string;

  @IsInt()
  @Min(1)
  @Max(10000000)
  inspectedQuantity!: number;

  @IsInt()
  @Min(0)
  @Max(10000000)
  passedQuantity!: number;

  @IsInt()
  @Min(0)
  @Max(10000000)
  rejectedQuantity!: number;

  @IsInt()
  @Min(0)
  @Max(10000000)
  reworkQuantity!: number;

  @IsOptional()
  @IsIn(['pending', 'passed', 'rework_required', 'rejected'])
  status?: 'pending' | 'passed' | 'rework_required' | 'rejected';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DefectInputDto)
  defects?: DefectInputDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CheckResultInputDto)
  results?: CheckResultInputDto[];
}

export class DecideQualityCheckDto {
  @IsIn(['passed', 'rework_required', 'rejected'])
  status!: 'passed' | 'rework_required' | 'rejected';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}
