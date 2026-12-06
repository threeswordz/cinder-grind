import assert from 'node:assert/strict';
import test from 'node:test';
import { logoutAndVerify } from './hr1a-logout-proof.mjs';

for (const status of [401, 200, 403, 404, 500]) {
  test('logout 204 followed by original-session status '+status, async () => {
    const calls = [];
    const result = await logoutAndVerify(async (path, method) => {
      calls.push([path, method]);
      return { status: path === '/auth/logout' ? 204 : status };
    });
    assert.deepEqual(calls, [['/auth/logout', 'POST'], ['/auth/me', 'GET']]);
    assert.deepEqual(result, { logoutHttpStatus: 204, revokedSessionHttpStatus: status, verified: status === 401 });
  });
}
test('failed logout cannot become a successful revocation proof', async () => {
  let calls = 0;
  const result = await logoutAndVerify(async () => { calls++; return { status: 500 }; });
  assert.equal(calls, 1);
  assert.deepEqual(result, { logoutHttpStatus: 500, revokedSessionHttpStatus: null, verified: false });
});
test('transport failure on logout or original-session probe fails closed', async () => {
  assert.deepEqual(await logoutAndVerify(async () => { throw Error('synthetic'); }),
    { logoutHttpStatus: 'FAILED', revokedSessionHttpStatus: null, verified: false });
  assert.deepEqual(await logoutAndVerify(async path => {
    if (path === '/auth/logout') return { status: 204 };
    throw Error('synthetic');
  }), { logoutHttpStatus: 204, revokedSessionHttpStatus: 'FAILED', verified: false });
});
