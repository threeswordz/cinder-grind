import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAccountsReceivableCsv as render, renderUnappliedReceiptsCsv } from './accounts-receivable-csv.ts';
const decimal = value => ({toFixed: places => { assert.equal(places, 2); return value; }});
const row = (overrides = {}) => ({clientInvoiceNumber:'CI-001',customer:{customerCode:'C-01',customerName:'บริษัท, "ตัวอย่าง"'},invoiceDate:new Date('2026-12-01T00:00:00Z'),dueDate:null,currencyCode:'THB',totalAmount:decimal('9007199254740993.01'),allocatedAmount:decimal('0.01'),outstandingAmount:decimal('9007199254740993.00'),...overrides});
test('exact canonical amounts, escaped customer, UTC dates and blank due date',()=>{
  const csv=render([row()]);
  assert.ok(csv.startsWith('\uFEFFInvoice,Customer code,'));
  assert.ok(csv.endsWith('"CI-001","C-01","บริษัท, ""ตัวอย่าง""","2026-12-01","","THB",9007199254740993.01,0.01,9007199254740993.00\r\n'));
});
test('formula-like labels and leading controls are escaped; negative numeric balance remains numeric',()=>{
  const csv=render([row({clientInvoiceNumber:'=1+1',customer:{customerCode:'\t+X',customerName:' \u0001@X'},dueDate:new Date('2026-12-02T00:00:00Z'),outstandingAmount:decimal('-0.01')})]);
  assert.ok(csv.endsWith('"\'=1+1","\'\t+X","\' \u0001@X","2026-12-01","2026-12-02","THB",9007199254740993.01,0.01,-0.01\r\n'));
});
test('empty export retains header; rows keep distinct currencies',()=>{
  assert.equal(render([]).split('\r\n').length,2);
  assert.equal(render([row(),row({currencyCode:'USD'})]).split('\r\n').length,4);
  assert.match(render([row({currencyCode:'USD'})]), /,"USD",/);
});
test('receipt export preserves exact approved balances and escapes spreadsheet formulas', () => {
  const csv = renderUnappliedReceiptsCsv([{
    paymentNumber: 'RC-01', paymentDate: '2026-12-07',
    customer: { customerCode: '=1+1', customerName: 'บริษัท, "ตัวอย่าง"' },
    receiptAmount: '90071992547409.93', allocatedAmount: '1.02', unappliedAmount: '90071992547408.91',
  }]);
  assert.ok(csv.startsWith('\uFEFFReceipt,Customer code,'));
  assert.ok(csv.endsWith('"RC-01","\'=1+1","บริษัท, ""ตัวอย่าง""","2026-12-07","THB",90071992547409.93,1.02,90071992547408.91\r\n'));
});
