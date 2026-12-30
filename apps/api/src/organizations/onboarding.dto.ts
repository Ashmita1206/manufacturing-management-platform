import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class FactoryLocationDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9_-]+$/)
  code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  address!: string;

  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}

export class CompanyProfileDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  @Matches(/\S/)
  companyName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  legalName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  businessType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  industry?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  registeredAddress?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FactoryLocationDto)
  factoryAddresses?: FactoryLocationDto[];

  @IsOptional()
  @IsString()
  @MaxLength(80)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  state?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  gstin?: string;

  @IsOptional()
  @ValidateIf((_o, v) => v !== undefined && v !== null && v !== '')
  @IsEmail()
  contactEmail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  contactPhone?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000000)
  employeeCount?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  locationCount?: number;
}

export class ManufacturingProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  industryKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  productsManufactured?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  productCategories?: string[];

  @IsOptional()
  @IsIn(['make_to_order', 'make_to_stock', 'both'])
  manufacturingModel?: 'make_to_order' | 'make_to_stock' | 'both';

  @IsOptional()
  @IsNumber()
  @Min(0)
  monthlyProductionCapacity?: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  capacityUnit?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  averageOrderVolume?: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  productionUnitDetails?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  productionLinesCount?: number;
}

export class OnboardingWorkflowStageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @Matches(/^[A-Za-z0-9_-]+$/)
  code!: string;

  @IsInt()
  @Min(1)
  position!: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  departmentCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  departmentName?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(8760)
  slaHours?: number;

  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @IsOptional()
  @IsBoolean()
  needsQc?: boolean;

  @IsOptional()
  @IsBoolean()
  requiresApproval?: boolean;
}

export class OnboardingWorkflowDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  industry?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => OnboardingWorkflowStageDto)
  stages!: OnboardingWorkflowStageDto[];
}

export class OnboardingDepartmentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9_-]+$/)
  code!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  unitCode?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  workerCount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  supervisorName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  supervisorContact?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000000)
  dailyCapacityUnits?: number;
}

export class OnboardingMachineDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  departmentCode?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  quantity?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  capacity?: string;
}

export class OnboardingShiftDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  startTime!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  endTime!: string;
}

export class DepartmentsWorkforceDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OnboardingDepartmentDto)
  departments!: OnboardingDepartmentDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OnboardingMachineDto)
  machines?: OnboardingMachineDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OnboardingShiftDto)
  shifts?: OnboardingShiftDto[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  workingDays?: string[];

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(24)
  workingHoursPerDay?: number;
}

export class OnboardingMaterialDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  sku!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  category!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  unitOfMeasurement!: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  currentStock?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  minimumThreshold?: number;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  storageLocation?: string;

  @IsOptional()
  @IsString()
  @MaxLength(180)
  supplierName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  supplierContact?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  leadTimeDays?: number;
}

export class BusinessFinanceConfigDto {
  @IsOptional()
  @IsString()
  @MaxLength(10)
  defaultCurrency?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  taxSystem?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  defaultTaxRatePercent?: number;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  gstin?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  invoicePrefix?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  paymentTermsDays?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  acceptedPaymentMethods?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(40)
  orderNumberFormat?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  dispatchPreferences?: string;
}

export class TeamInviteInputDto {
  @IsEmail()
  email!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  roleName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  fullName?: string;
}

export class InventorySetupDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  categories?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OnboardingMaterialDto)
  materials?: OnboardingMaterialDto[];
}

export class TeamSetupDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TeamInviteInputDto)
  invites?: TeamInviteInputDto[];
}

export class SaveOnboardingDraftDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(9)
  currentStep?: number;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  completedSteps?: number[];

  @IsOptional()
  @IsObject()
  companyProfile?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  manufacturingProfile?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  workflowConfig?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  departmentsWorkforce?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  inventorySetup?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  businessConfig?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  teamSetup?: Record<string, unknown>;
}

export class InitializeWorkspaceDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  idempotencyKey?: string;

  @ValidateNested()
  @Type(() => CompanyProfileDto)
  companyProfile!: CompanyProfileDto;

  @ValidateNested()
  @Type(() => ManufacturingProfileDto)
  manufacturingProfile!: ManufacturingProfileDto;

  @ValidateNested()
  @Type(() => OnboardingWorkflowDto)
  workflowConfig!: OnboardingWorkflowDto;

  @ValidateNested()
  @Type(() => DepartmentsWorkforceDto)
  departmentsWorkforce!: DepartmentsWorkforceDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => InventorySetupDto)
  inventorySetup?: InventorySetupDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => BusinessFinanceConfigDto)
  businessConfig?: BusinessFinanceConfigDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => TeamSetupDto)
  teamSetup?: TeamSetupDto;
}
