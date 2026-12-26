import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { HrPrivateCrypto } from '../hr/hr-private-crypto';

export type SalaryTransfer = Readonly<{ id: string; paidOn: Date; periodStart: Date; periodEnd: Date; amount: Prisma.Decimal }>;

/** Bank transfers behind recorded salaries: one recording, date and bank reference is one transfer. No names leave Payroll. */
@Injectable()
export class PayrollBankTransfers {
  constructor(private readonly crypto: HrPrivateCrypto) {}

  async list(tx: Prisma.TransactionClient, companyId: string, through: Date): Promise<SalaryTransfer[]> {
    const rows = await tx.hrPayrollPayment.findMany({ where: { companyId, paidOn: { lte: through } }, include: { run: { select: { periodStart: true, periodEnd: true } } }, orderBy: { id: 'asc' } });
    const groups = new Map<string, SalaryTransfer>();
    for (const row of rows) {
      const bytes = this.crypto.open(row.ciphertext, { companyId, employeeId: row.employeeId, category: 'payroll-payment', recordId: row.id, version: row.version });
      let data: { amount: string; reference: string };
      try { data = JSON.parse(bytes.toString('utf8')); } finally { bytes.fill(0); }
      const key = JSON.stringify([row.runId, row.runVersion, row.paidOn, data.reference]), old = groups.get(key);
      // The first payment stands for the whole transfer; payments never change, so it stays the same.
      groups.set(key, old ? { ...old, amount: old.amount.plus(data.amount) } : { id: row.id, paidOn: row.paidOn, ...row.run, amount: new Prisma.Decimal(data.amount) });
    }
    return [...groups.values()];
  }
}
