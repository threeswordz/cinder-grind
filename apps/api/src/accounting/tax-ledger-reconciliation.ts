import { satangText } from './ledger-contract';

// ACC-05 (ACC01.3): compares what Accounting recorded from the tax papers with what is approved and what is in the ledger.
// It reports differences only. It decides no tax point, rate, allocation or correction, and writes nothing.
export type Treatment = 'VAT_INPUT' | 'VAT_OUTPUT';
export type Issue = 'NO_TAX_RECORD' | 'NOT_POSTED' | 'POSTED_WITHOUT_VAT' | 'VAT_POSTED_RECORDED_AS_NONE' | 'TAX_DIFFERS' | 'BASE_DIFFERS' | 'DOCUMENT_DIFFERS' | 'PAPER_CHANGED' | 'DUPLICATE_DOCUMENT'
  | 'SOURCE_NOT_APPROVED' | 'PAYMENT_NOT_POSTED' | 'NO_CERTIFICATE' | 'WHT_NOT_POSTED' | 'WHT_POSTED_DIFFERS';
export type Source = Readonly<{ id: string; number: string; party: string; projectCode: string; date: string; amount: bigint; approved: boolean }>;
/** null: no decision yet. applies=false: decided that the document carries no such tax. */
export type Recorded = Readonly<{ applies: boolean; reportMonth: string | null; documentNumber: string | null; documentDate: string | null; base: bigint; tax: bigint; untaxed: bigint; papersSound: boolean }> | null;
export type Posted = Readonly<{ journalId: string; postingDate: string; vat: Readonly<{ base: bigint; tax: bigint; documentReference: string; documentDate: string }> | null }> | null;

const money = satangText, sum = <T>(rows: readonly T[], pick: (row: T) => bigint) => rows.reduce((total, row) => total + pick(row), 0n);
const inMonth = (date: string, month: string) => date.slice(0, 7) === month;
const byDocument = <T extends { date: string; number: string; id: string }>(a: T, b: T) => a.date + a.number + a.id < b.date + b.number + b.id ? -1 : 1;

/** repeated: the tax report already shows this document number more than once for the same party. */
export function vatIssues(source: Source, record: Recorded, posted: Posted, repeated = false): Issue[] {
  const issues: Issue[] = [];
  if (repeated) issues.push('DUPLICATE_DOCUMENT');
  if (!source.approved && (record?.applies || posted)) issues.push('SOURCE_NOT_APPROVED');
  if (!record) issues.push('NO_TAX_RECORD');
  if (!posted) issues.push('NOT_POSTED');
  if (record && !record.papersSound) issues.push('PAPER_CHANGED');
  if (!record || !posted) return issues;
  if (!record.applies) { if (posted.vat) issues.push('VAT_POSTED_RECORDED_AS_NONE'); return issues; }
  if (!posted.vat) { issues.push('POSTED_WITHOUT_VAT'); return issues; }
  if (record.tax !== posted.vat.tax) issues.push('TAX_DIFFERS');
  // The ledger base is the whole invoice less VAT, so it includes any part the paper shows without VAT.
  if (record.base + record.untaxed !== posted.vat.base) issues.push('BASE_DIFFERS');
  if (record.documentNumber !== posted.vat.documentReference || record.documentDate !== posted.vat.documentDate) issues.push('DOCUMENT_DIFFERS');
  return issues;
}

export type VatItem = Readonly<{ source: Source; record: Recorded; posted: Posted; repeated?: boolean }>;
/**
 * Register total for the report month, less VAT posted in the same calendar month, explained to the satang:
 * not posted + posted in another month - recorded in another month - not recorded + different amounts.
 */
export function vatSection(treatment: Treatment, month: string, items: readonly VatItem[]) {
  const counted = (item: VatItem) => !!item.record?.applies && item.record.reportMonth === month && item.source.approved;
  const here = (item: VatItem) => !!item.posted?.vat && inMonth(item.posted.postingDate, month);
  const tax = (item: VatItem) => item.record!.tax, vat = (item: VatItem) => item.posted!.vat!.tax;
  const registered = items.filter(counted), ledger = items.filter(here);
  const bridge = {
    register: sum(registered, tax), ledger: sum(ledger, vat),
    notPosted: sum(registered.filter(item => !item.posted?.vat), tax),
    postedInAnotherMonth: sum(registered.filter(item => item.posted?.vat && !here(item)), tax),
    recordedInAnotherMonth: sum(ledger.filter(item => !counted(item) && item.record?.applies && item.source.approved), vat),
    notRecorded: sum(ledger.filter(item => !item.record?.applies || !item.source.approved), vat),
    amountDifference: sum(registered.filter(here), item => tax(item) - vat(item)),
  };
  const difference = bridge.register - bridge.ledger;
  if (difference !== bridge.notPosted + bridge.postedInAnotherMonth - bridge.recordedInAnotherMonth - bridge.notRecorded + bridge.amountDifference) throw new Error('TAX_LEDGER_INCONSISTENT');
  const rows = [...items].sort((a, b) => byDocument(a.source, b.source)).map(({ source, record, posted, repeated }) => ({
    id: source.id, number: source.number, party: source.party, projectCode: source.projectCode, date: source.date, amount: money(source.amount),
    record: record && { applies: record.applies, reportMonth: record.reportMonth, documentNumber: record.documentNumber, documentDate: record.documentDate, base: money(record.base), tax: money(record.tax) },
    posted: posted && { journalId: posted.journalId, postingDate: posted.postingDate, base: posted.vat ? money(posted.vat.base) : null, tax: posted.vat ? money(posted.vat.tax) : null },
    issues: vatIssues(source, record, posted, repeated) }));
  return { treatment, rows, bridge: { register: money(bridge.register), ledger: money(bridge.ledger), difference: money(difference), notPosted: money(bridge.notPosted), postedInAnotherMonth: money(bridge.postedInAnotherMonth),
    recordedInAnotherMonth: money(bridge.recordedInAnotherMonth), notRecorded: money(bridge.notRecorded), amountDifference: money(bridge.amountDifference) } };
}

export type AccountLine = Readonly<{ accountId: string; journalId: string; date: string; sourceType: string; side: 'DEBIT' | 'CREDIT'; amount: bigint; fromInvoiceVat: boolean }>;
export type Account = Readonly<{ id: string; code: string; name: string }>;
/** Everything posted to a VAT account in the month, split into invoice VAT and every other entry. */
export function vatAccounts(accounts: readonly Account[], lines: readonly AccountLine[]) {
  return [...accounts].sort((a, b) => a.code < b.code ? -1 : 1).map(account => {
    const own = lines.filter(line => line.accountId === account.id), total = (side: string, invoice?: boolean) => money(sum(own.filter(line => line.side === side && (invoice === undefined || line.fromInvoiceVat === invoice)), line => line.amount));
    return { accountId: account.id, code: account.code, name: account.name, debit: total('DEBIT'), credit: total('CREDIT'), invoiceDebit: total('DEBIT', true), invoiceCredit: total('CREDIT', true), otherDebit: total('DEBIT', false), otherCredit: total('CREDIT', false),
      other: own.filter(line => !line.fromInvoiceVat).sort((a, b) => a.date + a.journalId < b.date + b.journalId ? -1 : 1).map(line => ({ journalId: line.journalId, date: line.date, sourceType: line.sourceType, side: line.side, amount: money(line.amount) })) };
  });
}

export type CertificateItem = Readonly<{ source: Source; record: Recorded; posted: boolean; repeated?: boolean }>;
/** Withholding on payments and receipts. The withheld amount itself has no ledger entry, so only the certificate and the payment are checked. */
export function certificateSection(month: string, items: readonly CertificateItem[]) {
  const rows = [...items].sort((a, b) => byDocument(a.source, b.source)).map(({ source, record, posted, repeated }) => {
    const issues: Issue[] = [];
    if (repeated) issues.push('DUPLICATE_DOCUMENT');
    if (!source.approved && record?.applies) issues.push('SOURCE_NOT_APPROVED');
    if (!record) issues.push('NO_TAX_RECORD');
    if (record && !record.papersSound) issues.push('PAPER_CHANGED');
    if (!posted && source.approved) issues.push('PAYMENT_NOT_POSTED');
    return { id: source.id, number: source.number, party: source.party, projectCode: source.projectCode, date: source.date, amount: money(source.amount), posted,
      record: record && { applies: record.applies, reportMonth: record.reportMonth, documentNumber: record.documentNumber, documentDate: record.documentDate, base: money(record.base), tax: money(record.tax) }, issues };
  });
  return { rows, recordedTax: money(sum(items.filter(item => item.record?.applies && item.record.reportMonth === month && item.source.approved), item => item.record!.tax)) };
}

export type IncomeItem = Readonly<{ source: Source; withheld: bigint; postedNet: bigint; certificate: boolean; papersSound: boolean }>;
/** Tax that a payer of other income kept back. Here the ledger has its own entry, so both amounts are compared. */
export function incomeSection(items: readonly IncomeItem[]) {
  const rows = [...items].sort((a, b) => byDocument(a.source, b.source)).map(({ source, withheld, postedNet, certificate, papersSound }) => {
    const issues: Issue[] = [];
    if (withheld > 0n && !certificate) issues.push('NO_CERTIFICATE');
    if (!papersSound) issues.push('PAPER_CHANGED');
    if (withheld > 0n && postedNet === 0n) issues.push('WHT_NOT_POSTED');
    else if (withheld !== postedNet) issues.push('WHT_POSTED_DIFFERS');
    return { id: source.id, number: source.number, party: source.party, projectCode: source.projectCode, date: source.date, amount: money(source.amount), withheld: money(withheld), posted: money(postedNet), issues };
  });
  const withheld = sum(items, item => item.withheld), posted = sum(items, item => item.postedNet);
  return { rows, withheld: money(withheld), posted: money(posted), difference: money(withheld - posted) };
}
