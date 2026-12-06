import assert from 'node:assert/strict';
import test from 'node:test';
import { hrPrivateFields, safeHrPrivateValues } from '../hr/hr-private-projection.ts';

test('private HR masked projection fails closed on unexpected fields or plaintext', () => {
  const masked = { identityNumber: '••••', passportNumber: '••••' };
  assert.deepEqual(safeHrPrivateValues('identity', masked, true), masked);
  assert.throws(() => safeHrPrivateValues('identity', { identityNumber: 'PRIVATE_NUMBER' }, true));
  assert.throws(() => safeHrPrivateValues('identity', { bankName: '••••' }, true));
  assert.throws(() => safeHrPrivateValues('bank', { accountNumber: '••••', salaryAmount: '••••' }, true));
  assert.throws(() => safeHrPrivateValues('bank', ['••••'], true));
  assert.throws(() => safeHrPrivateValues('identity', null, true));
  assert.throws(() => safeHrPrivateValues('identity', { identityNumber: 7 }, true));
  assert.throws(() => safeHrPrivateValues('identity', { identityNumber: '••••', rawValues: 'SECRET' }, true));
});

test('explicit private reveal only permits category-known string fields', () => {
  assert.deepEqual(safeHrPrivateValues('bank', { accountNumber: 'SYNTHETIC_PRIVATE' }, false),
    { accountNumber: 'SYNTHETIC_PRIVATE' });
  assert.throws(() => safeHrPrivateValues('bank', { identityNumber: 'SYNTHETIC_PRIVATE' }, false));
  assert.throws(() => safeHrPrivateValues('bank', { accountNumber: null }, false));
  assert.ok(hrPrivateFields.identity.includes('dateOfBirth'));
  assert.ok(hrPrivateFields.bank.includes('accountHolder'));
});

test('private projection snapshots its data and rejects inherited or accessor values', () => {
  const input = {accountNumber:'••••'};
  const output = safeHrPrivateValues('bank', input, true);
  input.accountNumber = 'SYNTHETIC_SECRET';
  assert.deepEqual(output, {accountNumber:'••••'});
  assert.throws(() => safeHrPrivateValues('bank', Object.create({salary:'PRIVATE'}), true));
  let called = false;
  const accessor = Object.defineProperty({}, 'accountNumber', {enumerable:true,get(){called=true;return '••••';}});
  assert.throws(() => safeHrPrivateValues('bank', accessor, true));
  assert.equal(called,false);
  assert.throws(() => safeHrPrivateValues('bank', Object.defineProperty({},'accountNumber',{value:'••••'}), true));
  assert.throws(() => safeHrPrivateValues('bank', {[Symbol('private')]:'••••'}, true));
  assert.throws(() => safeHrPrivateValues('unknown', {}, true));
});
