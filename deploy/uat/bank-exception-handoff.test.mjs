import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reconcileSyntheticBankPayments as reconcile } from './bank-reconciliation.mjs';
import { prepareSyntheticBankExceptionHandoff as prepare } from './bank-exception-handoff.mjs';
const scope = { companyCode: 'SYN_COMPANY', accountCode: 'SYN_BANK', currency: 'THB' };
const bank = (id, reference, direction = 'INBOUND') => ({ ...scope, id, date: '2026-12-01', direction, satang: '9007199254740993', reference });
const payment = (id, reference, direction) => ({ ...bank(id, reference, direction), state: 'APPROVED', cancelled: false });
const envelope = () => ({ ...scope, fromDate: '2026-12-01', toDate: '2026-12-02', bank: [bank('B1', 'MATCH'), bank('B2', null)], payments: [payment('P1', 'MATCH'), payment('P2', 'OTHER', 'OUTBOUND')] });
const review = (e, referrals = []) => ({ sourceFingerprint: reconcile(e).sourceFingerprint, referrals });
const all = [{ side: 'bank', row: 2 }, { side: 'payments', row: 2 }];
test('each unresolved row must be explicitly referred; handoff never resolves or posts', () => {
  const e = envelope();
  const partial = prepare(e, review(e, [all[0]]));
  assert.equal(partial.status, 'REFERRAL_INCOMPLETE'); assert.equal(partial.pendingCount, 1);
  const r = prepare(e, review(e, [...all].reverse()));
  assert.equal(r.status, 'SYNTHETIC_HANDOFF_PREPARED'); assert.equal(r.exceptionCount, 2); assert.equal(r.pendingCount, 0);
  assert.deepEqual(r.exceptions, [{ side: 'bank', row: 2, reason: 'MISSING_REFERENCE', referred: true }, { side: 'payments', row: 2, reason: 'NO_EXACT_CANDIDATE', referred: true }]);
  assert.equal(r.unresolvedTotals.bank.inflowSatang, '9007199254740993'); assert.equal(r.unresolvedTotals.payments.outflowSatang, '9007199254740993');
  for (const field of ['actualReconciliation', 'postingAuthorized', 'closeAuthorized', 'productionAuthorized']) assert.equal(r[field], false);
  assert.equal(r.writeCount, 0); assert(!JSON.stringify(r).includes('OTHER')); assert(!JSON.stringify(r).includes('B2'));
});
test('stale source, reordered source, and forged fingerprint fail closed', () => {
  const e = envelope(), prior = review(e, all);
  assert.equal(prepare({ ...e, bank: [...e.bank].reverse() }, prior).issues[0].code, 'STALE_SOURCE');
  assert.equal(prepare(e, { ...prior, sourceFingerprint: '0'.repeat(64) }).issues[0].code, 'STALE_SOURCE');
});
test('matched, nonexistent, duplicate, wrong-side and malformed referrals denied', () => {
  const e = envelope();
  for (const refs of [[{ side: 'bank', row: 1 }], [{ side: 'bank', row: 3 }]]) assert.equal(prepare(e, review(e, refs)).issues[0].code, 'NOT_AN_EXCEPTION');
  assert.equal(prepare(e, review(e, [all[0], all[0]])).issues[0].code, 'DUPLICATE_REFERRAL');
  for (const ref of [{ side: 'other', row: 2 }, { side: 'bank', row: '2' }, { side: 'bank', row: 0 }, { ...all[0], resolved: true }]) assert.equal(prepare(e, review(e, [ref])).issues[0].code, 'REFERRAL_INVALID');
});
test('real or invalid source denied and no-exception source does not authorize close', () => {
  const e = envelope(); assert.equal(prepare({ ...e, companyCode: 'REAL' }, review(e)).issues[0].code, 'SOURCE_INVALID');
  const exact = { ...e, bank: [e.bank[0]], payments: [e.payments[0]] };
  const r = prepare(exact, review(exact)); assert.equal(r.status, 'NO_EXCEPTIONS'); assert.equal(r.closeAuthorized, false);
});
test('accessor and arbitrary decision fields cannot be smuggled into review', () => {
  const e = envelope(); let called = false; const r = review(e);
  Object.defineProperty(r, 'referrals', { get() { called = true; return all; }, enumerable: true });
  assert.equal(prepare(e, r).issues[0].code, 'REVIEW_INVALID'); assert.equal(called, false);
  assert.equal(prepare(e, { ...review(e), approved: true }).issues[0].code, 'REVIEW_INVALID');
});
test('CLI exit codes distinguish prepared, incomplete, invalid without leaking malformed input', () => {
  const script = fileURLToPath(new URL('./bank-exception-handoff.mjs', import.meta.url));
  const run = input => spawnSync(process.execPath, [script], { input, encoding: 'utf8', timeout: 10000 });
  const e = envelope(); const good = run(JSON.stringify({ envelope: e, review: review(e, all) })); assert.equal(good.status, 0); assert.equal(JSON.parse(good.stdout).status, 'SYNTHETIC_HANDOFF_PREPARED');
  assert.equal(run(JSON.stringify({ envelope: e, review: review(e) })).status, 2);
  const invalid = run('{"PRIVATE":'); assert.equal(invalid.status, 1); assert(!invalid.stdout.includes('PRIVATE'));
});

test('pending and referred amounts reconcile independently by side and direction; referral never settles an exception',()=>{
 const e=envelope();
 e.bank.push(bank('B3','UNMATCHED','OUTBOUND'));
 e.payments.push(payment('P3','UNMATCHED-PAY','INBOUND'));
 const result=prepare(e,review(e,[all[0],{side:'payments',row:3}]));
 const huge='9007199254740993',minus='-'+huge;
 assert.equal(result.status,'REFERRAL_INCOMPLETE');
 assert.equal(result.pendingCount,2);
 assert.deepEqual(result.referralWork,{
  bank:{referred:{count:1,inflowSatang:huge,outflowSatang:'0',netSatang:huge},pending:{count:1,inflowSatang:'0',outflowSatang:huge,netSatang:minus}},
  payments:{referred:{count:1,inflowSatang:huge,outflowSatang:'0',netSatang:huge},pending:{count:1,inflowSatang:'0',outflowSatang:huge,netSatang:minus}}
 });
 assert.deepEqual(result.unresolvedTotals,{bank:{inflowSatang:huge,outflowSatang:huge,netSatang:'0'},payments:{inflowSatang:huge,outflowSatang:huge,netSatang:'0'}});
 assert.equal(result.actualReconciliation,false);assert.equal(result.closeAuthorized,false);
 assert.ok(!JSON.stringify(result).includes('UNMATCHED'));
});
test('all referred work still preserves unresolved monetary totals, exact empty handoff has zero counts',()=>{
 const e=envelope(),r=prepare(e,review(e,all));
 assert.equal(r.status,'SYNTHETIC_HANDOFF_PREPARED');
 assert.equal(r.referralWork.bank.pending.count,0);
 assert.equal(r.referralWork.payments.pending.count,0);
 assert.equal(r.referralWork.bank.referred.inflowSatang,r.unresolvedTotals.bank.inflowSatang);
 assert.equal(r.referralWork.payments.referred.outflowSatang,r.unresolvedTotals.payments.outflowSatang);
 const exact={...e,bank:[e.bank[0]],payments:[e.payments[0]]},empty=prepare(exact,review(exact));
 for(const g of Object.values(empty.referralWork))for(const b of Object.values(g))assert.deepEqual(b,{count:0,inflowSatang:'0',outflowSatang:'0',netSatang:'0'});
});
