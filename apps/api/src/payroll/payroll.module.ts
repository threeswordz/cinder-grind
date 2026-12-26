import { Module } from '@nestjs/common';

import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { HrPrivateCrypto } from '../hr/hr-private-crypto';
import { PrismaModule } from '../prisma/prisma.module';
import { PayrollBankTransfers } from './payroll-bank-transfers';
import { PayrollController } from './payroll.controller';
import { PayrollService } from './payroll.service';

@Module({ imports: [PrismaModule, AuditModule, AuthModule, AuthorizationModule], controllers: [PayrollController],
  providers: [PayrollService, PayrollBankTransfers, { provide: HrPrivateCrypto, useFactory: () => new HrPrivateCrypto() }], exports: [PayrollBankTransfers] })
export class PayrollModule {}
