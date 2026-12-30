import { IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export const KNOWLEDGE_CATEGORIES = [
  'sop',
  'cutting',
  'stitching',
  'overlock',
  'finishing',
  'packing',
  'quality',
  'material_handling',
  'incident',
  'playbook',
] as const;

export class IngestKnowledgeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  docKey!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsIn(KNOWLEDGE_CATEGORIES)
  category!: (typeof KNOWLEDGE_CATEGORIES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(20)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  sourceType?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(40000)
  content!: string;
}

export class SearchKnowledgeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  query!: string;

  @IsOptional()
  @IsIn(KNOWLEDGE_CATEGORIES)
  category?: (typeof KNOWLEDGE_CATEGORIES)[number];

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(10)
  limit?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(0.99)
  scoreThreshold?: number;
}
