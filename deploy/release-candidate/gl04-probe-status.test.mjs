import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesRoleProbeStatus } from './gl04-probe-status.mjs';

const allowed = { ALLOW: [200, 201, 204], DENY_AUTH: [403, 404], DENY_POLICY: [403, 409] };
for (const [outcome, statuses] of Object.entries(allowed)) {
  test(outcome + ' accepts only its explicit status contract', () => {
    for (let status = 100; status <= 599; status++) {
      assert.equal(matchesRoleProbeStatus(outcome, status), statuses.includes(status), String(status));
    }
  });
}
test('missing or expired session never proves authenticated role scope', () => {
  for (const outcome of Object.keys(allowed)) assert.equal(matchesRoleProbeStatus(outcome, 401), false);
});
test('unknown outcomes and nonnumeric statuses fail closed', () => {
  for (const status of ['403', null, undefined, NaN, Infinity, 403.5, true]) {
    assert.equal(matchesRoleProbeStatus('DENY_AUTH', status), false);
  }
  assert.equal(matchesRoleProbeStatus('UNKNOWN', 403), false);
});
