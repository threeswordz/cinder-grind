import assert from 'node:assert/strict';
import test from 'node:test';
import { withHrDownloadCustody } from './hr-download-custody.ts';
const zero = bytes => assert.ok(bytes.every(byte => byte === 0));
test('successful commit returns the exact original byte buffer', async () => {
  const bytes = Buffer.from('synthetic byte custody');
  const result = await withHrDownloadCustody(async register => {
    register(bytes); return {bytes, fileName:'synthetic.txt'};
  });
  assert.equal(result.bytes, bytes);
  assert.equal(bytes.toString(), 'synthetic byte custody');
});
test('audit rejection after decryption wipes plaintext and preserves the error', async () => {
  const bytes = Buffer.from('synthetic audit rejection'), failure = new Error('audit failed');
  await assert.rejects(withHrDownloadCustody(async register => {
    register(bytes); throw failure;
  }), error => error === failure);
  zero(bytes);
});
test('serialization retry wipes the abandoned attempt before the successor returns', async () => {
  const prior = Buffer.from('synthetic abandoned'), next = Buffer.from('synthetic committed');
  const result = await withHrDownloadCustody(async register => {
    register(prior); register(next); zero(prior); return {bytes:next};
  });
  assert.equal(result.bytes.toString(), 'synthetic committed');
});
test('failed final attempt wipes every attempt including the last', async () => {
  const prior = Buffer.from('synthetic first'), next = Buffer.from('synthetic final');
  await assert.rejects(withHrDownloadCustody(async register => {
    register(prior); register(next); throw new Error('commit uncertain');
  }), /commit uncertain/);
  zero(prior); zero(next);
});
test('unregistered or substituted return is denied and both buffers erased', async () => {
  const first = Buffer.from('synthetic registered'), second = Buffer.from('synthetic substitute');
  await assert.rejects(withHrDownloadCustody(async register => {
    register(first); return {bytes:second};
  }), /HR_DOWNLOAD_CUSTODY_MISMATCH/);
  zero(first); zero(second);
  const absent = Buffer.from('synthetic unregistered');
  await assert.rejects(withHrDownloadCustody(async () => ({bytes:absent})), /HR_DOWNLOAD_CUSTODY_MISMATCH/);
  zero(absent);
});
test('authorization failure before decryption remains an ordinary rejection', async () => {
  await assert.rejects(withHrDownloadCustody(async () => {throw new Error('denied');}), /denied/);
});
