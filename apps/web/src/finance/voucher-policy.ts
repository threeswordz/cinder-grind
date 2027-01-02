/** What goes on an internal payment or receipt voucher. Only recorded figures: nothing is netted, taxed or posted here. */
export type Pair = readonly [string, string];
export type Voucher = Readonly<{ title: string; note: string | null; reference: string; date: string | null; projectId: string | null; party: Pair; amount: string; paidAmountBlank: boolean;
  details: Pair[]; lines: Pair[]; approvals: Pair[]; signatures: string[] }>;

const PAY = 'ใบสำคัญจ่าย / Payment voucher', RECEIPT = 'ใบสำคัญรับ / Receipt voucher';
const PAYER = 'ผู้จ่ายเงิน / Paid by', PAYEE = 'ผู้รับเงิน / Received by';
const satang = (text: string) => { const match = /^(\d{1,16})(?:\.(\d{1,2}))?$/.exec(text); if (!match) throw new Error('VOUCHER_AMOUNT_INVALID'); return BigInt(match[1]! + (match[2] ?? '').padEnd(2, '0')); };
/** Exact baht with separators, or nothing is printed. */
export function baht(amount: string): string {
  const text = satang(amount).toString().padStart(3, '0'), whole = text.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ',');
  return whole + '.' + text.slice(-2);
}
const pairs = (rows: Array<readonly [string, string | null | undefined]>): Pair[] => rows.flatMap(([label, value]) => value ? [[label, value] as const] : []);
const day = (value: string | null | undefined) => value ? value.slice(0, 10).split('-').reverse().join('/') : null;
const shortId = (id: string) => id.slice(0, 8).toUpperCase();
type Person = { displayName: string } | null | undefined;

export type PaymentFacts = { state: string; paymentNumber: string; paymentDirection: string; paymentDate: string; projectId: string; amount: string; currencyCode: string; paymentMethod: string | null; reference: string | null;
  supplier: { supplierName: string } | null; customer: { customerName: string } | null; subcontractor: { subcontractorName: string } | null; createdBy: Person; approvedBy: Person;
  supplierAllocations: ReadonlyArray<{ allocatedAmount: string; supplierInvoice: { supplierInvoiceNumber: string; supplierReference: string } }>;
  clientAllocations: ReadonlyArray<{ allocatedAmount: string; clientInvoice: { clientInvoiceNumber: string } }>;
  subcontractAllocations: ReadonlyArray<{ allocatedAmount: string; subcontractCertification: { certificationNumber: string } }> };

/** Approved payments and receipts in baht; a draft, rejected or cancelled one has no voucher. */
export function paymentVoucher(row: PaymentFacts): Voucher | null {
  if (row.state !== 'APPROVED' || row.currencyCode !== 'THB') return null;
  const incoming = row.paymentDirection === 'INBOUND';
  const allocations = [...row.supplierAllocations.map(item => [item.supplierInvoice.supplierInvoiceNumber + ' · ' + item.supplierInvoice.supplierReference, item.allocatedAmount] as const),
    ...row.clientAllocations.map(item => [item.clientInvoice.clientInvoiceNumber, item.allocatedAmount] as const),
    ...row.subcontractAllocations.map(item => [item.subcontractCertification.certificationNumber, item.allocatedAmount] as const)];
  const left = satang(row.amount) - allocations.reduce((total, [, amount]) => total + satang(amount), 0n);
  if (left < 0n) return null;
  const cents = left.toString().padStart(3, '0');
  return { title: incoming ? RECEIPT : PAY, note: incoming ? 'เอกสารภายใน ไม่ใช่ใบเสร็จรับเงินหรือใบกำกับภาษี / Internal record, not a receipt or tax invoice for the customer.' : null,
    reference: row.paymentNumber, date: day(row.paymentDate), projectId: row.projectId,
    party: [incoming ? 'รับจาก / Received from' : 'จ่ายให้ / Pay to', row.supplier?.supplierName ?? row.customer?.customerName ?? row.subcontractor?.subcontractorName ?? '—'],
    amount: baht(row.amount), paidAmountBlank: false, details: pairs([['วิธีชำระ / Method', row.paymentMethod], ['อ้างอิง / Payment reference', row.reference]]),
    lines: [...allocations.map(([label, amount]) => [label, baht(amount)] as const), ...(left > 0n ? [['ยังไม่จัดสรร / Not allocated', baht(cents.slice(0, -2) + '.' + cents.slice(-2))] as const] : [])],
    approvals: pairs([['ผู้จัดทำ / Prepared by', row.createdBy?.displayName], ['ผู้อนุมัติ / Approved by', row.approvedBy?.displayName]]),
    signatures: incoming ? [PAYEE, 'ผู้ตรวจสอบ / Checked by'] : [PAYER, PAYEE] };
}

export type ClaimVoucherFacts = { id: string; state: string; projectId: string; amount: string; spentOn: string; description: string; advanceReason: string; claimant: { displayName: string }; reviewedBy: Person; approvedBy: Person;
  paymentMethod: string | null; paidOn: string | null; paymentReference: string | null };
export function claimVoucher(row: ClaimVoucherFacts): Voucher | null {
  if (!['APPROVED', 'PAID', 'RECEIVED'].includes(row.state)) return null;
  return { title: PAY, note: 'เบิกคืนเงินทดรองจ่ายของพนักงาน / Reimbursement of money the employee paid.', reference: 'RB-' + shortId(row.id), date: day(row.paidOn), projectId: row.projectId,
    party: ['จ่ายให้ / Pay to', row.claimant.displayName], amount: baht(row.amount), paidAmountBlank: false,
    details: pairs([['รายการ / For', row.description], ['วันที่พนักงานจ่าย / Employee paid on', day(row.spentOn)], ['เหตุผลที่ทดรองจ่าย / Why own money', row.advanceReason],
      ['วิธีชำระ / Method', row.paymentMethod === 'CASH' ? 'เงินสด / Cash' : row.paymentMethod === 'TRANSFER' ? 'โอนเงิน / Transfer' : null], ['อ้างอิง / Payment reference', row.paymentReference]]),
    lines: [], approvals: pairs([['ผู้ตรวจ / Checked by', row.reviewedBy?.displayName], ['ผู้อนุมัติ / Approved by', row.approvedBy?.displayName]]), signatures: [PAYER, PAYEE] };
}

export type PettyVoucherFacts = { id: string; kind: string; state: string; projectId: string | null; amount: string; description: string; settledAmount: string | null; settledOn: string | null; recipientName: string | null;
  receiptMissingReason: string | null; requestedBy: { displayName: string }; reviewedBy: Person; approvedBy: Person };
/** Only money paid out for an expense has a voucher; limits, top-ups and returns are fund movements. */
export function pettyCashVoucher(row: PettyVoucherFacts, fund: string): Voucher | null {
  if (row.kind !== 'EXPENSE' || !['APPROVED', 'PAID'].includes(row.state)) return null;
  const paid = row.state === 'PAID' && !!row.settledAmount;
  return { title: PAY, note: 'เงินสดย่อย / Petty cash', reference: 'PC-' + shortId(row.id), date: paid ? day(row.settledOn) : null, projectId: row.projectId,
    party: ['จ่ายให้ / Pay to', row.recipientName ?? '........................................'], amount: baht(paid ? row.settledAmount! : row.amount), paidAmountBlank: !paid,
    details: pairs([['กองทุน / Fund', fund], ['รายการ / For', row.description], ['ไม่มีใบเสร็จเพราะ / No receipt because', row.receiptMissingReason]]), lines: [],
    approvals: pairs([['ผู้ขอเบิก / Requested by', row.requestedBy.displayName], ['ผู้ตรวจ / Checked by', row.reviewedBy?.displayName], ['ผู้อนุมัติ / Approved by', row.approvedBy?.displayName]]), signatures: [PAYER, PAYEE] };
}

export const voucherWords = {
  en: { open: 'Print voucher', print: 'Print or save as PDF', back: 'Close voucher', retry: 'Try again', noIdentity: 'The Company tax number or address is not set, so it is left blank.' },
  th: { open: 'พิมพ์ใบสำคัญ', print: 'พิมพ์หรือบันทึกเป็น PDF', back: 'ปิดใบสำคัญ', retry: 'ลองอีกครั้ง', noIdentity: 'ยังไม่ได้ตั้งเลขภาษีหรือที่อยู่บริษัท จึงเว้นว่างไว้' },
  'zh-TW': { open: '列印憑單', print: '列印或另存 PDF', back: '關閉憑單', retry: '重試', noIdentity: '尚未設定公司稅號或地址，因此留白。' },
} as const;
