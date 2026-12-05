import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const old=readFileSync(new URL('../../apps/api/prisma/migrations/20261204140500_client_receipt_issuance_transition_guard/migration.sql',import.meta.url),'utf8');
const next=readFileSync(new URL('../../apps/api/prisma/migrations/20261205014000_client_receipt_selected_confirmation_integrity/migration.sql',import.meta.url),'utf8');
const anchor="AND c.snapshot_hash=x.snapshot_hash AND x.snapshot_hash ~ '^[a-f0-9]{64}$'";
const predicate="AND c.snapshot_hash=encode(sha256(convert_to(c.snapshot::text,'UTF8')),'hex')\n            AND (SELECT count(*)=1 AND COALESCE(bool_and(\n                  a.actor_user_id=c.confirmed_by_user_id\n                  AND a.new_values=jsonb_build_object('confirmationId',c.id::text,'snapshotHash',c.snapshot_hash,'arRecognized',false,'issued',false)\n                ),false)\n                FROM public.audit_logs a\n                WHERE a.company_id=c.company_id AND a.entity_type='CLIENT_INVOICE'\n                  AND a.entity_id=c.client_invoice_id AND a.action='BILLING_CONFIRMATION_EVIDENCE'\n                  AND a.new_values->>'confirmationId'=c.id::text)";
test('only selected confirmation predicate changes each receipt function; predecessor body pins are exact',()=>{
 const beforeInsert=old.match(/CREATE OR REPLACE FUNCTION public\.erp_client_receipt_allocation_insert_guard\(\)[\s\S]*?\$\$ LANGUAGE plpgsql;/)[0];
 const beforeTransition=old.match(/CREATE FUNCTION public\.acc03_client_receipt_transition_guard\(\)[\s\S]*?\$transition\$;/)[0];
 assert.equal(next.split(anchor).length,5);
 assert.equal(next.split(predicate).length,3);
 assert.equal(next.split('$$ LANGUAGE plpgsql;').length,2);
 assert.equal(next.split('$transition$;').length,2);
 assert.ok(next.includes('$prior_insert$'+beforeInsert.split('$$')[1]+'$prior_insert$'));
 assert.ok(next.includes('$prior_transition$'+beforeTransition.split('$transition$')[1]+'$prior_transition$'));
 const [prefix,body]=next.split('CREATE OR REPLACE FUNCTION public.erp_client_receipt_allocation_insert_guard()');
 assert.ok(prefix.endsWith('$preflight$;\n'));
 assert.equal('CREATE OR REPLACE FUNCTION public.erp_client_receipt_allocation_insert_guard()'+body,
 beforeInsert.replace(anchor,()=>anchor+'\n            '+predicate)+'\n'+beforeTransition.replace(anchor,()=>anchor+'\n            '+predicate).replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION')+'\nREVOKE ALL ON FUNCTION public.acc03_client_receipt_transition_guard() FROM PUBLIC;\nCOMMIT;\n');
});
