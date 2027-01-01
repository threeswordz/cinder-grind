import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { HrPrivateCrypto } from '../hr/hr-private-crypto';

export type SalaryTransfer = Readonly<{ id: string; paidOn: Date; periodStart: Date; periodEnd: Date; amount: Prisma.Decimal }>;

/** Bank transfers behind recorded salaries: one recording, date and bank reference is one transfer.
 *  A transfer is named by its own random identity, so no name or personal payment key leaves Payroll. */
@Injectable()
export class PayrollBankTransfers {
  constructor(private readonly crypto: HrPrivateCrypto) {}

  async list(tx: Prisma.TransactionClient, companyId: string, through: Date): Promise<SalaryTransfer[]> {
    // A transfer with an approved reversal no longer counts towards its bank total.
    const rows = await tx.hrPayrollPayment.findMany({ where: { companyId, paidOn: { lte: through }, reversals: { none: { state: 'APPROVED' } } }, include: { run: { select: { periodStart: true, periodEnd: true } } }, orderBy: { id: 'asc' } });
    const groups = new Map<string, SalaryTransfer>();
    for (const row of rows) {
      const bytes = this.crypto.open(row.ciphertext, { companyId, employeeId: row.employeeId, category: 'payroll-payment', recordId: row.id, version: row.version });
      let data: { amount: string };
      try { data = JSON.parse(bytes.toString('utf8')); } finally { bytes.fill(0); }
      const old = groups.get(row.transferId);
      groups.set(row.transferId, old ? { ...old, amount: old.amount.plus(data.amount) } : { id: row.transferId, paidOn: row.paidOn, ...row.run, amount: new Prisma.Decimal(data.amount) });
    }
    return [...groups.values()];
  }
}
