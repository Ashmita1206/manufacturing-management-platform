import { IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

export class CreateOrgDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @Matches(/\S/)
  legalName!: string;

  @IsOptional()
  @Matches(/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/)
  gstin?: string;
}

export class CreateUnitDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  @Matches(/\S/)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9_-]+$/)
  code!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  location?: string;
}

export class CreateDepartmentDto {
  @IsOptional()
  @IsUUID()
  unitId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  @Matches(/\S/)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9_-]+$/)
  code!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000000)
  dailyCapacityUnits?: number;
}
