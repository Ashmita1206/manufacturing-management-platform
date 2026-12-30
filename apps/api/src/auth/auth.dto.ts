import { IsEmail, IsNotEmpty, IsString, Length, MaxLength } from 'class-validator';

export class CredentialsDto {
  @IsString()
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsString()
  @Length(10, 128)
  password!: string;
}

export class RefreshDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  refreshToken!: string;
}
