import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {reconcileMappedBankStatementSeries as verify} from './bank-statement-continuity.mjs';
import {reconcileMappedBankStatement} from './bank-statement-intake.mjs';

const scope = {companyCode: 'SYN_COMPANY', accountCode: 'SYN_BANK', currency: 'THB'};
const header = 'id,date,direction,satang,reference\n';
const firstDay = '2028-02-29';
const lastDay = '2028-03-01';
const privateReference = 'FIXTURE PAYMENT';
const pinned = statement => {
  const {expectedFingerprint: previous, ...payload} = statement;
  const result = reconcileMappedBankStatement({...scope, ...payload});
  assert.ok(result.statementFingerprint, JSON.stringify(result.issues));
  return {...payload, expectedFingerprint: result.statementFingerprint};
};
function statement(date, direction, satang, openingSatang, closingSatang) {
  return pinned({
    fromDate: date, toDate: date, bankCsv: `${header}B,${date},${direction},${satang},${privateReference}\n`,
    payments: [{...scope, id: `P-${date}`, date, direction, satang, reference: privateReference, state: 'APPROVED', cancelled: false}],
    statementBalances: {openingSatang, closingSatang},
  });
}
const series = () => ({...scope, fromDate: firstDay, toDate: lastDay, statements: [
  statement(firstDay, 'INBOUND', '9007199254740993', '-100', '9007199254740893'),
  statement(lastDay, 'OUTBOUND', '9007199254740994', '9007199254740893', '-101'),
]});
const issue = result => result.issues[0].code;

test('carries matching exact signed balances across a leap-day boundary', () => {
  const input = series();
  const result = verify(input);
  assert.equal(result.status, 'SYNTHETIC_SERIES_VERIFIED');
  assert.equal(result.statementCount, 2);
  assert.deepEqual([result.openingSatang, result.closingSatang], ['-100', '-101']);
  assert.deepEqual(result.totals.bank, {inflowSatang: '9007199254740993', outflowSatang: '9007199254740994', netSatang: '-1'});
  assert.deepEqual(result.totals.bank, result.totals.matched);
  assert.equal(result.counts.exactCandidates, 2);
  assert.deepEqual(verify(input, {expectedFingerprint: result.seriesFingerprint}), result);
  for (const key of ['statementCompletenessVerified', 'accountAssignmentVerified', 'actualReconciliation', 'closeAuthorized', 'postingAuthorized', 'productionAuthorized']) {
    assert.equal(result[key], false);
  }
  assert.equal(result.writeCount, 0);
  assert.ok(!JSON.stringify(result).includes(privateReference));
});

test('holds a gap, overlapping statement, out-of-order statement, or incomplete requested interval', () => {
  for (const alter of [
    input => { input.statements[1] = statement('2028-03-02', 'OUTBOUND', '9007199254740994', '9007199254740893', '-101'); input.toDate = '2028-03-02'; },
    input => { input.statements[0] = pinned({...input.statements[0], toDate: lastDay}); },
    input => input.statements.reverse(),
    input => input.statements.pop(),
  ]) {
    const input = series();
    alter(input);
    assert.equal(issue(verify(input)), 'BANK_SERIES_INTERVAL_DISCONTINUITY');
  }
});

test('holds a carry mismatch even when both statements balance and have valid local pins', () => {
  const input = series();
  input.statements[1] = pinned({...input.statements[1], statementBalances: {openingSatang: '9007199254740894', closingSatang: '-100'}});
  assert.deepEqual(verify(input).issues, [{code: 'BANK_SERIES_BALANCE_DISCONTINUITY', statement: 2}]);
});

test('requires each exact statement pin and rejects cross-period approved-payment replay', () => {
  const input = series();
  delete input.statements[0].expectedFingerprint;
  assert.equal(issue(verify(input)), 'BANK_SERIES_STATEMENT_PIN_REQUIRED');
  Object.assign(input, series());
  input.statements[0].bankCsv = input.statements[0].bankCsv.replaceAll('\n', '\r\n');
  assert.equal(issue(verify(input)), 'BANK_STATEMENT_PIN_MISMATCH');
  Object.assign(input, series());
  input.statements[1].payments[0].id = input.statements[0].payments[0].id;
  input.statements[1] = pinned(input.statements[1]);
  assert.equal(issue(verify(input)), 'BANK_SERIES_DUPLICATE_PAYMENT');
});

test('CLI carries aggregate exceptions and holds a mismatched series pin', () => {
  const script = fileURLToPath(new URL('./bank-statement-continuity.mjs', import.meta.url));
  const cli = (input, ...args) => spawnSync(process.execPath, [script, ...args], {input: JSON.stringify(input), encoding: 'utf8', timeout: 10000});
  const input = series();
  const first = cli(input);
  assert.equal(first.status, 0, first.stderr);
  const pin = JSON.parse(first.stdout).seriesFingerprint;
  assert.equal(cli(input, pin).status, 0);
  input.statements[1] = pinned({...input.statements[1], payments: []});
  const result = cli(input);
  assert.equal(result.status, 2, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.status, 'SYNTHETIC_SERIES_EXCEPTIONS');
  assert.equal(receipt.totals.unresolvedBank.outflowSatang, '9007199254740994');
  assert.equal(receipt.counts.bankUnresolved, 1);
  const changed = cli(input, pin);
  assert.equal(changed.status, 1);
  assert.equal(issue(JSON.parse(changed.stdout)), 'BANK_SERIES_PIN_MISMATCH');
});
