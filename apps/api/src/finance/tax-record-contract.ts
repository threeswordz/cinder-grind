import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { replayChain, type Chain, type ChainEvent } from './finance-event-chain';
import { exactFields as exact, stepEvidence, type StepEvidence } from './finance-step';
import { financeDate, financeNullableString, financeObject, financeString, financeUuid } from './finance-validation';
import { chequeInvalid as invalid, chequeToday } from './payment-cheque-contract';

// ACC01.3 (DEC-047, 16 November 2026): Accounting keeps tax invoices and withholding certificates here, and the external accountant checks and files.
// Every figure is copied from the paper. Nothing here knows a tax rate or decides what is taxable.
export const taxKinds = {
  'input-vat': { entity: 'TAX_INPUT_VAT', view: 'finance.supplier_invoice.view', edit: 'finance.supplier_invoice.edit', attachedTo: 'SUPPLIER_INVOICE', vat: true, evidence: ['TAX_INVOICE'], optional: [] },
  'output-vat': { entity: 'TAX_OUTPUT_VAT', view: 'finance.client_invoice.view', edit: 'finance.client_invoice.edit', attachedTo: 'CLIENT_INVOICE', vat: true, evidence: ['TAX_INVOICE'], optional: [] },
  'wht-paid': { entity: 'TAX_WHT_PAID', view: 'finance.payment.view', edit: 'finance.payment.submit', attachedTo: 'PAYMENT', vat: false, evidence: [], optional: ['SIGNED_CERTIFICATE'] },
  'wht-received': { entity: 'TAX_WHT_RECEIVED', view: 'finance.payment.view', edit: 'finance.payment.submit', attachedTo: 'PAYMENT', vat: false, evidence: ['WHT_CERTIFICATE'], optional: [] },
} as const satisfies Record<string, { entity: string; view: string; edit: string; attachedTo: string; vat: boolean; evidence: readonly string[]; optional: readonly string[] }>;
export type TaxKind = keyof typeof taxKinds;
export const taxActions = { RECORD: { from: ['NONE', 'REMOVED'], to: 'RECORDED' }, CORRECT: { from: ['RECORDED'], to: 'RECORDED' }, REMOVE: { from: ['RECORDED'], to: 'REMOVED' } } as const;
export type TaxAction = keyof typeof taxActions;
export const withholdingForms = ['PND3', 'PND53', 'PND54'] as const;

export type TaxLine = Readonly<{ incomeType: string; base: string; tax: string }>;
/** applies=false keeps the decision that a bill or payment carries no such tax, so it leaves the to-do list. */
export type TaxDetails = Readonly<{ applies: false }> | Readonly<{ applies: true; documentNumber: string; documentDate: string; reportMonth: string; base: string; tax: string; untaxed: string | null; form: string | null; lines: readonly TaxLine[] }>;
export type TaxCommand = Readonly<{ requestKey: string; expectedVersion: number; note: string | null; details: TaxDetails | null; evidence: readonly StepEvidence[] }>;

const NONE: TaxDetails = { applies: false };
function money(input: Record<string, unknown>, field: string, zero = false) {
  const value = input[field];
  if (typeof value !== 'string' || !/^\d{1,13}(\.\d{1,2})?$/.test(value)) return invalid(field, 'Must be an amount with at most 2 decimal places.');
  const amount = new Prisma.Decimal(value);
  return zero || amount.greaterThan(0) ? amount : invalid(field, 'Must be greater than zero.');
}
const monthNumber = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));

export function taxCommand(kind: TaxKind, action: TaxAction, input: Record<string, unknown>, today = chequeToday()): TaxCommand {
  const { vat, evidence, optional } = taxKinds[kind], common = ['requestKey', 'expectedVersion', 'note'], none = action !== 'REMOVE' && input.applies === false;
  exact(input, action === 'REMOVE' ? common : none ? [...common, 'applies'] : [...common, 'applies', 'documentNumber', 'documentDate', 'reportMonth', 'evidence', ...(vat ? ['base', 'tax', 'untaxed'] : ['lines', ...(kind === 'wht-paid' ? ['form'] : [])])]);
  if (!Number.isSafeInteger(input.expectedVersion) || Number(input.expectedVersion) < 0) invalid('expectedVersion', 'Must be a whole number.');
  const head = { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: Number(input.expectedVersion), note: action === 'RECORD' && !none ? financeNullableString(input, 'note') : financeString(input, 'note', 5000) };
  if (action === 'REMOVE') return { ...head, details: null, evidence: [] };
  if (none) return { ...head, details: NONE, evidence: [] };
  if (input.applies !== true) invalid('applies', 'Must be true or false.');
  const documentDate = financeDate(input, 'documentDate')!.toISOString().slice(0, 10), reportMonth = input.reportMonth;
  if (documentDate > today) invalid('documentDate', 'Cannot be in the future.');
  if (typeof reportMonth !== 'string' || !/^2\d{3}-(0[1-9]|1[0-2])$/.test(reportMonth)) return invalid('reportMonth', 'Choose a month.');
  const later = monthNumber(reportMonth) - monthNumber(documentDate);
  if (later < 0 || later > 12) invalid('reportMonth', 'Must be the month of the document or within 12 months after it.');
  const lines = vat ? [] : withheld(input);
  const base = vat ? money(input, 'base') : lines.reduce((sum, line) => sum.plus(line.base), new Prisma.Decimal(0)), tax = vat ? money(input, 'tax') : lines.reduce((sum, line) => sum.plus(line.tax), new Prisma.Decimal(0));
  if (tax.greaterThanOrEqualTo(base)) invalid('tax', 'Tax must be less than the amount it is based on.');
  const form = kind === 'wht-paid' ? withholdingForms.find(item => item === input.form) ?? invalid('form', 'Choose PND3, PND53 or PND54.') : null;
  return { ...head, evidence: stepEvidence(input.evidence, evidence, optional), details: { applies: true, documentNumber: financeString(input, 'documentNumber', 100), documentDate, reportMonth, base: base.toFixed(2), tax: tax.toFixed(2),
    untaxed: vat ? money(input, 'untaxed', true).toFixed(2) : null, form, lines } };
}
function withheld(input: Record<string, unknown>): TaxLine[] {
  if (!Array.isArray(input.lines) || !input.lines.length || input.lines.length > 10) return invalid('lines', 'Enter 1 to 10 kinds of income.');
  return input.lines.map((raw: unknown) => {
    const line = financeObject(raw);
    exact(line, ['incomeType', 'base', 'tax']);
    const base = money(line, 'base'), tax = money(line, 'tax');
    if (tax.greaterThanOrEqualTo(base)) invalid('tax', 'Tax must be less than the amount it is based on.');
    return { incomeType: financeString(line, 'incomeType', 200), base: base.toFixed(2), tax: tax.toFixed(2) };
  });
}

/** VAT papers must add up to the whole invoice. A withheld amount cannot be based on more than the payment could have settled. */
export function assertTaxFits(kind: TaxKind, details: TaxDetails, sourceAmount: Prisma.Decimal) {
  if (!details.applies) return;
  const base = new Prisma.Decimal(details.base), tax = new Prisma.Decimal(details.tax);
  if (taxKinds[kind].vat) { if (!base.plus(tax).plus(details.untaxed!).equals(sourceAmount)) invalid('base', 'The amount before VAT, the VAT and the amount without VAT must add up to ' + sourceAmount.toFixed(2) + '.'); }
  else if (base.greaterThan(sourceAmount.plus(tax))) invalid('lines', 'The amount paid is less than the amounts on the certificate.');
}

export type TaxRecord = Readonly<{ state: 'NONE' | 'RECORDED' | 'REMOVED'; version: number; details: TaxDetails | null; chain: Chain }>;
export function replayTaxRecord(kind: TaxKind, events: readonly ChainEvent[]): TaxRecord {
  const broken = (): never => { throw new ConflictException({ code: 'TAX_RECORD_HISTORY_INVALID', detail: 'The saved history of this tax record is not valid.' }); };
  const chain = replayChain(events, taxActions, broken), last = chain.steps.at(-1);
  const details = chain.steps.map(step => step.action === 'REMOVE' ? step.saved.details === null ? null : broken() : saved(kind, step.saved.details) ?? broken()).at(-1) ?? null;
  return { state: chain.state as TaxRecord['state'], version: chain.version, details: last ? details : null, chain };
}
function saved(kind: TaxKind, value: unknown): TaxDetails | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>, amount = (item: unknown) => typeof item === 'string' && /^\d+\.\d{2}$/.test(item);
  if (row.applies === false) return NONE;
  const lines = Array.isArray(row.lines) ? row.lines as TaxLine[] : null, vat = taxKinds[kind].vat;
  if (row.applies !== true || ![row.documentNumber, row.documentDate, row.reportMonth].every(item => typeof item === 'string') || !amount(row.base) || !amount(row.tax) || !lines || vat !== amount(row.untaxed) || vat !== (lines.length === 0) ||
      lines.some(line => typeof line?.incomeType !== 'string' || !amount(line.base) || !amount(line.tax))) return null;
  return row as unknown as TaxDetails;
}
