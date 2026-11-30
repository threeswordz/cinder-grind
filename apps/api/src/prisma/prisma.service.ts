import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { assertXpRuntimeRole } from '../authorization/xp-runtime-role-preflight';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  async onModuleInit(): Promise<void> {
    await this.$connect();
    if (process.env.NODE_ENV === 'production') {
      try {
        if (process.env.XP_MIGRATION_DATABASE_URL !== undefined) throw new Error('migration credential in runtime');
        await assertXpRuntimeRole(this);
      } catch {
        await this.$disconnect();
        throw new Error('XP_RUNTIME_ROLE_STARTUP_HOLD');
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
