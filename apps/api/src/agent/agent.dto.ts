import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class ConversationTurnDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @MinLength(1)
  @MaxLength(6000)
  content!: string;
}

export class RunAgentDto {
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  goal!: string;

  @IsOptional()
  @IsUUID()
  orderId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  orderNumber?: string;

  @IsOptional()
  @IsIn(['production', 'simulated_test'])
  executionMode?: 'production' | 'simulated_test';

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ConversationTurnDto)
  conversationHistory?: ConversationTurnDto[];

  @IsOptional()
  @IsBoolean()
  simulateInterruption?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  simulateToolFailure?: string;
}

export class DecideApprovalDto {
  @IsIn(['approved', 'rejected'])
  decision!: 'approved' | 'rejected';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @IsOptional()
  @IsBoolean()
  simulateInterruptionAfterTool?: boolean;
}

export class ResumeAgentDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class RunEvalDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  orderNumber?: string;

  @IsOptional()
  @IsIn(['simulated_test', 'live_model'])
  mode?: 'simulated_test' | 'live_model';
}
