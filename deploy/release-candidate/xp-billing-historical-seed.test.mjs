import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const runner=readFileSync(new URL('./xp-billing-historical-native.mjs',import.meta.url),'utf8');
const guard=readFileSync(new URL('../../apps/api/prisma/migrations/20261002065000_v0_6_b_client_invoice_number_period_guard/migration.sql',import.meta.url),'utf8');
test('historical seed uses immutable predecessor invoice number period without guard modification',()=>{
 const m=runner.match(/'((?:CI)[0-9]{4}-[0-9]+)','([0-9]{4}-[0-9]{2}-[0-9]{2})'/);assert.ok(m);assert.equal(m[1].slice(2,6),m[2].slice(2,4)+m[2].slice(5,7));
 assert.ok(guard.includes('CLIENT_INVOICE_NUMBER_PERIOD_MISMATCH'));
 assert.doesNotMatch(runner,/DISABLE TRIGGER|session_replication_role/);
});
