import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { accountantRights, accountantWords, amount, lastMonth, mayMakeAccountantFile, megabytes, sheetTotal } from '../finance/accountant-file-policy.ts';

test('every label exists in Thai and Traditional Chinese, for every warning the server can send', () => {
  for (const [locale, script] of [['th', /\p{Script=Thai}/u], ['zh-TW', /\p{Script=Han}/u]]) { assert.deepEqual(Object.keys(accountantWords[locale]).sort(), Object.keys(accountantWords.en).sort());
    for (const [key, value] of Object.entries(accountantWords[locale])) assert.match(value, script, locale + ' ' + key); }
  const server = readFileSync(new URL('../../../api/src/finance/accountant-file.service.ts', import.meta.url), 'utf8');
  for (const key of ['waiting-purchases', 'waiting-sales', 'waiting-payments', 'bank-missing', 'bank-unchecked', 'no-paper', 'hidden-paper', 'tax-paper']) assert.ok(server.includes("key: '" + key + "'") && accountantWords.en[key], key);
  for (const kind of ['input-vat', 'output-vat', 'wht-paid', 'wht-received']) for (const prefix of ['undecided-', 'repeated-']) assert.ok(accountantWords.en[prefix + kind], prefix + kind);
  for (const key of ['petty-cash', 'reimbursements', 'other-income', 'borrowing']) assert.ok(server.includes("['" + key + "', ") && accountantWords.en[key], key);
  assert.ok(server.includes('[' + accountantRights.map(code => "'" + code + "'").join(', ') + ']'));
});
test('only someone with every right sees the menu entry', () => {
  assert.equal(mayMakeAccountantFile(accountantRights), true); for (const code of accountantRights) assert.equal(mayMakeAccountantFile(accountantRights.filter(item => item !== code)), false, code);
});
test('totals are exact, and mixed lists have none', () => {
  const sheet = (key, kinds, rows) => ({ key, columns: kinds.map(kind => ({ kind })), rows });
  assert.deepEqual([sheetTotal(sheet('payments', ['text', 'money'], [['a', '0.10'], ['b', '0.20'], ['c', null]])), sheetTotal(sheet('input-vat', ['money', 'money', 'money'], [['1000.00', '70.00', '5.00']])), sheetTotal(sheet('payables', ['money'], [['-1.50'], ['1.00']])), sheetTotal(sheet('bank', ['money'], [['1.00']])), sheetTotal(sheet('x', ['text'], []))], ['0.30', '70.00', '-0.50', null, null]);
  assert.deepEqual([amount('1234567.5'), megabytes(1_572_864), lastMonth(new Date(2027, 0, 15)), lastMonth(new Date(2026, 2, 31))], ['1,234,567.50', '1.5 MB', '2026-12', '2026-02']);
});
