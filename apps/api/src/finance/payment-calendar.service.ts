import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuthenticatedUserContext } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { withinStep, type StepTx as Tx } from './finance-step';
import { chequeToday } from './payment-cheque-contract';
import { isPayDate, payDateFor, upcomingPayDates } from './payment-calendar';

const day = (date: Date) => date.toISOString().slice(0, 10), bangkokDay = (date: Date) => day(new Date(date.getTime() + 7 * 3_600_000));
const allocations = { where: { payment: { state: { in: ['DRAFT', 'SUBMITTED', 'APPROVED'] } } }, select: { allocatedAmount: true, payment: { select: { state: true, paymentNumber: true } } } } satisfies Prisma.SupplierInvoice$paymentAllocationsArgs;
const project = { select: { id: true, projectCode: true, projectName: true } } as const;
type Allocated = { allocatedAmount: Prisma.Decimal; payment: { state: string; paymentNumber: string } };
const owed = (total: Prisma.Decimal, rows: readonly Allocated[]) => ({ left: rows.reduce((sum, r) => r.payment.state === 'APPROVED' ? sum.minus(r.allocatedAmount) : sum, total), openPayments: rows.filter(r => r.payment.state !== 'APPROVED').map(r => r.payment.paymentNumber) });

/** The one active company-wide default calendar, or null when it is missing or ambiguous. */
async function companyCalendar(tx: Tx, companyId: string) {
  const rows = await tx.workingCalendar.findMany({ where: { companyId, projectId: null, isDefault: true, isActive: true }, take: 2, select: { calendarName: true, weekdays: { select: { weekdayNo: true, isWorking: true } }, exceptions: { select: { exceptionDate: true, isWorkingOverride: true } } } });
  return rows.length === 1 ? rows[0]! : null;
}

/** Owner decision, 26 December 2026: paying outside the regular dates needs the approver's written reason. An agreed instalment keeps its own date. */
export async function assertPaymentTiming(tx: Tx, payment: { id: string; companyId: string; paymentDirection: string; paymentDate: Date }, reason: string | undefined) {
  if (payment.paymentDirection !== 'OUTBOUND' || reason?.trim() || await tx.paymentPlanInstalment.count({ where: { paymentId: payment.id } })) return;
  const calendar = await companyCalendar(tx, payment.companyId), regular = calendar && isPayDate(calendar, day(payment.paymentDate));
  if (regular) return;
  throw new ConflictException({ code: 'PAYMENT_URGENT_REASON', detail: regular === null ? 'The company calendar is not set up, so the payment date cannot be checked. Write the reason for this date in the comment.'
    : 'This is not a regular payment date (15th or month end). Write the reason for paying on this date in the comment.' });
}

@Injectable()
export class PaymentCalendarService {
  constructor(private readonly prisma: PrismaService, private readonly access: ProjectAccessService) {}

  async calendar(auth: AuthenticatedUserContext) {
    return withinStep(this.prisma, auth, ['finance.payment.view', 'finance.supplier_invoice.view'], async (tx, live) => {
      const calendar = await companyCalendar(tx, live.companyId), dates = calendar && upcomingPayDates(calendar, chequeToday()), can = (code: string) => live.permissions.includes(code);
      const scope = { companyId: live.companyId, project: await this.access.scopeWhere(live, tx) };
      const bills = await tx.supplierInvoice.findMany({ where: { ...scope, state: 'APPROVED', currencyCode: 'THB', paymentPlans: { none: { state: 'APPROVED' } } }, orderBy: { submittedAt: 'asc' },
        select: { id: true, supplierInvoiceNumber: true, totalAmount: true, dueDate: true, submittedAt: true, project, supplier: { select: { supplierName: true } }, paymentAllocations: allocations } });
      const works = can('subcontracts.certification.view') ? await tx.subcontractCertification.findMany({ where: { companyId: live.companyId, agreement: { project: scope.project }, state: 'APPROVED', reversedAt: null, currencyCode: 'THB', netCertifiedAmount: { not: null }, paymentPlans: { none: { state: 'APPROVED' } } }, orderBy: { submittedAt: 'asc' },
        select: { id: true, certificationNumber: true, netCertifiedAmount: true, submittedAt: true, agreement: { select: { project, subcontractor: { select: { subcontractorName: true } } } }, paymentAllocations: allocations } }) : [];
      const claims = can('finance.reimbursement.view') && ['review', 'approve', 'pay'].some(name => can('finance.reimbursement.' + name)) ? await tx.employeeReimbursement.findMany({ where: { ...scope, state: 'APPROVED' }, orderBy: { createdAt: 'asc' },
        select: { id: true, amount: true, createdAt: true, project, claimant: { select: { displayName: true } } } }) : [];
      // A plan outlives a reversed certificate, so the bill or certificate itself must still be owed.
      const parts = can('finance.payment_plan.view') ? await tx.paymentPlanInstalment.findMany({ where: { plan: { ...scope, state: 'APPROVED', AND: { OR: [{ supplierInvoice: { state: 'APPROVED' } }, { certification: { state: 'APPROVED', reversedAt: null } }] } }, OR: [{ paymentId: null }, { payment: { state: { not: 'APPROVED' } } }] }, orderBy: { dueDate: 'asc' },
        select: { id: true, number: true, amount: true, dueDate: true, payment: { select: { paymentNumber: true, state: true } }, plan: { select: { project, supplierInvoice: { select: { supplierInvoiceNumber: true, supplier: { select: { supplierName: true } } } },
          certification: { select: { certificationNumber: true, agreement: { select: { subcontractor: { select: { subcontractorName: true } } } } } } } } } }) : [];
      type Item = { kind: 'BILL' | 'SUBCONTRACT' | 'REIMBURSEMENT' | 'INSTALMENT'; id: string; reference: string; party: string; project: { id: string; projectCode: string; projectName: string }; amount: Prisma.Decimal; readyOn: string | null; dueDate: string | null; payOn: string | null; openPayments: string[] };
      const place = (readyOn: string | null) => readyOn && dates ? payDateFor(dates, readyOn) : null;
      const items: Item[] = [
        ...bills.map((b): Item => { const { left, openPayments } = owed(b.totalAmount, b.paymentAllocations), readyOn = b.submittedAt && bangkokDay(b.submittedAt); return { kind: 'BILL', id: b.id, reference: b.supplierInvoiceNumber, party: b.supplier.supplierName, project: b.project, amount: left, readyOn, dueDate: b.dueDate && day(b.dueDate), payOn: place(readyOn), openPayments }; }),
        ...works.map((c): Item => { const { left, openPayments } = owed(c.netCertifiedAmount!, c.paymentAllocations), readyOn = c.submittedAt && bangkokDay(c.submittedAt); return { kind: 'SUBCONTRACT', id: c.id, reference: c.certificationNumber, party: c.agreement.subcontractor.subcontractorName, project: c.agreement.project, amount: left, readyOn, dueDate: null, payOn: place(readyOn), openPayments }; }),
        ...claims.map((r): Item => { const readyOn = bangkokDay(r.createdAt); return { kind: 'REIMBURSEMENT', id: r.id, reference: 'Reimbursement', party: r.claimant.displayName, project: r.project, amount: r.amount, readyOn, dueDate: null, payOn: place(readyOn), openPayments: [] }; }),
        ...parts.map((p): Item => ({ kind: 'INSTALMENT', id: p.id, reference: (p.plan.supplierInvoice?.supplierInvoiceNumber ?? p.plan.certification!.certificationNumber) + ' · instalment ' + p.number, party: p.plan.supplierInvoice?.supplier.supplierName ?? p.plan.certification!.agreement.subcontractor.subcontractorName, project: p.plan.project, amount: p.amount, readyOn: null, dueDate: day(p.dueDate), payOn: day(p.dueDate), openPayments: p.payment && ['DRAFT', 'SUBMITTED'].includes(p.payment.state) ? [p.payment.paymentNumber] : [] })),
      ];
      return { today: chequeToday(), calendarName: calendar?.calendarName ?? null, dates, items: items.filter(item => item.amount.gt(0)).map(item => ({ ...item, amount: item.amount.toFixed(2) })) };
    });
  }
}
