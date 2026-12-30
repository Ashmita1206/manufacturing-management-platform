import { SetMetadata } from '@nestjs/common';

export const PERM_KEY = 'perm';
export const Need = (permission: string) => SetMetadata(PERM_KEY, permission);
