/** What each difference means and what to do about it. The server decides which apply; nothing here changes a record. */
export const issueLabel: Readonly<Record<string, readonly [string, string]>> = {
  NO_TAX_RECORD: ['No tax record yet.', 'Record the tax from the paper, or record that there is none.'],
  NOT_POSTED: ['Not in the accounts.', 'Post the invoice, or find out why it was not posted.'],
  POSTED_WITHOUT_VAT: ['Posted without a VAT line, but the tax record shows VAT.', 'Ask the accountant how to correct it.'],
  VAT_POSTED_RECORDED_AS_NONE: ['Recorded as no VAT, but VAT was posted.', 'Check the paper. Either the tax record or the posted entry is wrong.'],
  TAX_DIFFERS: ['The VAT recorded and the VAT posted differ.', 'Check the tax invoice, then correct the tax record or ask the accountant about the entry.'],
  BASE_DIFFERS: ['The amount before VAT differs.', 'Check the tax invoice, then correct the tax record or ask the accountant about the entry.'],
  DOCUMENT_DIFFERS: ['The tax invoice number or date differs.', 'Check the number and date on the tax invoice.'],
  PAPER_CHANGED: ['A saved paper is missing or changed.', 'Attach the paper again and correct the tax record.'],
  DUPLICATE_DOCUMENT: ['The same document number is recorded more than once.', 'Check that one paper was not recorded twice.'],
  SOURCE_NOT_APPROVED: ['The invoice or payment is no longer approved.', 'Take the tax record out, and ask the accountant about any posted entry.'],
  PAYMENT_NOT_POSTED: ['The payment or receipt is not in the accounts.', 'Post it.'],
  NO_CERTIFICATE: ['No withholding certificate is attached.', 'Get the certificate from the payer and attach it.'],
  WHT_NOT_POSTED: ['The tax the payer kept is not in the accounts.', 'Post it through the ledger entry sheet.'],
  WHT_POSTED_DIFFERS: ['The tax kept and the tax in the accounts differ.', 'Compare the receipt with the entry sheet and ask the accountant.'],
};
export const limitationText: Readonly<Record<string, string>> = {
  NOT_A_FILING: 'This compares records. It is not a tax return; the external accountant checks and files.',
  WITHHOLDING_NOT_IN_LEDGER: 'Tax we or a customer withheld on a payment has no entry of its own in the accounts. Only the certificate and the payment are checked.',
  PAPER_TEXT_NOT_READ: 'The system checks that a saved paper is unchanged. It does not read what the paper says.',
};
export const bridgeLines = [
  ['register', 'VAT in the tax records'], ['ledger', 'VAT posted in the accounts'], ['difference', 'Difference'], ['notPosted', 'Recorded, not posted'], ['postedInAnotherMonth', 'Recorded here, posted in another month'],
  ['recordedInAnotherMonth', 'Posted here, reported in another month'], ['notRecorded', 'Posted here, no tax record'], ['amountDifference', 'Different amounts'],
] as const;

type Money = string;
export type TaxRecord = { applies: boolean; reportMonth: string | null; documentNumber: string | null; documentDate: string | null; base: Money; tax: Money } | null;
export type Row = { id: string; number: string; party: string; projectCode: string; date: string; amount: Money; issues: string[]; record?: TaxRecord };
export type VatRow = Row & { record: TaxRecord; posted: { journalId: string; postingDate: string; base: Money | null; tax: Money | null } | null };
export type Vat = { treatment: 'VAT_INPUT' | 'VAT_OUTPUT'; rows: VatRow[]; bridge: Record<(typeof bridgeLines)[number][0], Money> };
export type Account = { accountId: string; code: string; name: string; debit: Money; credit: Money; invoiceDebit: Money; invoiceCredit: Money; otherDebit: Money; otherCredit: Money; other: Array<{ journalId: string; date: string; sourceType: string; side: 'DEBIT' | 'CREDIT'; amount: Money }> };
export type Report = { companyId: string; month: string; currency: 'THB'; official: false; monthEnded: boolean; issues: number; digest: string; limitations: string[]; vat: Vat[]; accounts: Account[];
  withholding: { paid: { rows: Row[]; recordedTax: Money }; received: { rows: Row[]; recordedTax: Money } }; otherIncome: { rows: Array<Row & { withheld: Money; posted: Money }>; withheld: Money; posted: Money; difference: Money } };

const satang = (text: string) => { const match = /^(-?)(\d{1,16})\.(\d{2})$/.exec(text); if (!match) throw new Error('The figures from the server could not be read.'); return BigInt(match[1]! + match[2]! + match[3]!); };

/** Shows nothing unless the figures are for this Company and month and the bridge adds up to the satang. */
export function checkReport(view: Report, companyId: string, month: string): Report {
  if (view.companyId !== companyId || view.month !== month || view.currency !== 'THB' || view.official !== false || !/^[0-9a-f]{64}$/.test(view.digest) || view.vat.length !== 2) throw new Error('These are not the figures that were asked for. Reload them.');
  for (const { bridge } of view.vat) {
    const at = (key: keyof Vat['bridge']) => satang(bridge[key]);
    if (at('difference') !== at('register') - at('ledger') || at('difference') !== at('notPosted') + at('postedInAnotherMonth') - at('recordedInAnotherMonth') - at('notRecorded') + at('amountDifference')) throw new Error('The figures from the server do not add up, so they are not shown.');
  }
  for (const row of [...view.vat.flatMap(part => part.rows), ...view.withholding.paid.rows, ...view.withholding.received.rows, ...view.otherIncome.rows])
    if (row.issues.some(code => !Object.hasOwn(issueLabel, code))) throw new Error('The server reported something this screen does not know. Reload the page.');
  return view;
}

/** Reported in one month and posted in another can be right; it is shown for the accountant, not counted as an error. */
export const otherMonth = (row: VatRow) => !!row.record?.applies && !!row.posted?.tax && row.record.reportMonth !== row.posted.postingDate.slice(0, 7);
export const needsLooking = (row: Row | VatRow) => row.issues.length > 0 || ('posted' in row && typeof row.posted === 'object' && otherMonth(row));
