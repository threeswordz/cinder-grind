import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';

test('bank reconciliation menu requires every permission required by both read routes',()=>{
 const consoleSource=readFileSync(new URL('../AdminConsole.tsx',import.meta.url),'utf8');
 const controller=readFileSync(new URL('../../../api/src/finance/bank-reconciliation.controller.ts',import.meta.url),'utf8');
 assert.match(consoleSource,/key: 'bank-reconciliation',\s*label: 'Bank Reconciliation',\s*permission: '__bank_reconciliation__'/);
 const menu=consoleSource.match(/section\.permission === '__bank_reconciliation__'\s*\? \[([^\]]+)\]\.every\(\s*\(permission\) => user\.permissions\.includes\(permission\),?\s*\)/);
 assert.ok(menu,'menu must require ALL permissions, not any');
 const required=[...menu[1].matchAll(/'([^']+)'/g)].map(m=>m[1]).sort();
 assert.deepEqual(required,['finance.bank_reconciliation.view','finance.payment.view','projects.access_all']);
 for(const route of ['list','detail']){
  const match=controller.match(new RegExp('@RequirePermissions\\(([^)]+)\\)\\s*async '+route+'\\('));
  assert.ok(match,route);
  assert.deepEqual([...match[1].matchAll(/'([^']+)'/g)].map(m=>m[1]).sort(),required,route);
 }
});
