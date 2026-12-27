import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';

import { accountantWorkbook, paperName, paperParts, zipFile, type AccountantSheet } from './accountant-workbook';

const unzip = (zip: Buffer) => { const files = new Map<string, Buffer>(); let at = 0;
  while (zip.readUInt32LE(at) === 0x04034b50) { const size = zip.readUInt32LE(at + 18), label = zip.readUInt16LE(at + 26), from = at + 30 + label, data = zip.subarray(from, from + size); files.set(zip.subarray(at + 30, from).toString('utf8'), zip.readUInt16LE(at + 8) === 8 ? inflateRawSync(data) : data); at = from + size; }
  return files; };
const sheet: AccountantSheet = { key: 'a', th: 'ซื้อ', en: 'Purchases', columns: [{ th: 'วันที่', en: 'Date', kind: 'date' }, { th: 'ชื่อ', en: 'Name', kind: 'text' }, { th: 'จำนวนเงิน', en: 'Amount', kind: 'money' }], rows: [['2026-01-31', '=1+1 <&"\u0007', '1070.00'], [null, null, '-0.10']] };

test('amounts and dates are real values, and text can never run as a formula', () => {
  const files = unzip(accountantWorkbook([sheet, { ...sheet, key: 'b', en: 'Sales' }])), body = files.get('xl/worksheets/sheet1.xml')!.toString('utf8');
  assert.match(body, /<c r="A2" s="3"><v>46053<\/v>/); assert.match(body, /<c r="C2" s="2"><v>1070\.00<\/v>/); assert.match(body, /<c r="C3" s="2"><v>-0\.10<\/v>/); assert.match(body, /t="inlineStr"><is><t xml:space="preserve">=1\+1 &lt;&amp;&quot;<\/t>/); assert.ok(!body.includes('<f>') && !body.includes('r="A3"'));
  assert.match(files.get('xl/workbook.xml')!.toString('utf8'), /name="ซื้อ Purchases" sheetId="1"/); assert.ok(files.has('xl/worksheets/sheet2.xml'));
  assert.ok(accountantWorkbook([sheet]).equals(accountantWorkbook([sheet])));
  assert.throws(() => accountantWorkbook([sheet, { ...sheet, key: 'b' }]), /same name/); assert.throws(() => accountantWorkbook([{ ...sheet, rows: [['31/01/2026', null, null]] }]), /Not a date/); assert.throws(() => accountantWorkbook([{ ...sheet, rows: [[null, null, '1,070']] }]), /Not an amount/); assert.throws(() => accountantWorkbook([{ ...sheet, rows: [[null]] }]), /Wrong number/);
});
test('paper names are safe everywhere and keep their type', () => {
  assert.equal(paperName('1-purchases', 'SI/1:2', 1, '..\\..\\a?.pdf'), '1-purchases/SI_1_2 - 1 - _.._a_.pdf'); assert.equal(paperName('x', '..', 2, ' . '), 'x/file - 2 - file');
  assert.equal(paperName('x', 'N', 1, 'ใบกำกับ'.repeat(30) + '.pdf').length, 'x/N - 1 - '.length + 60 + 4);
});
test('papers are split by size and count, and stored unchanged', () => {
  assert.deepEqual(paperParts([4, 4, 4, 20, 1].map(size => ({ size })), 10, 9).map(part => part.map(row => row.size)), [[4, 4], [4], [20], [1]]); assert.deepEqual(paperParts([1, 1, 1].map(size => ({ size })), 10, 2).map(part => part.length), [2, 1]); assert.deepEqual(paperParts([], 1, 1), []);
  assert.deepEqual([...unzip(zipFile([{ name: 'ก/a.pdf', bytes: Buffer.from('one') }, { name: 'b', bytes: Buffer.alloc(0) }], false))].map(([name, bytes]) => [name, bytes.toString()]), [['ก/a.pdf', 'one'], ['b', '']]);
});
