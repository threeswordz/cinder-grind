import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {bridgeLines,checkReport,issueLabel,limitationText,needsLooking,otherMonth} from '../accounting/tax-ledger-policy.ts';
const api=name=>readFileSync(new URL('../../../api/src/accounting/'+name,import.meta.url),'utf8');
test('every difference and limitation the server can send has plain wording and a next action',()=>{
  const source=api('tax-ledger-reconciliation.ts'),codes=[...source.match(/export type Issue = ([^;]+);/)[1].matchAll(/'([A-Z_]+)'/g)].map(x=>x[1]);
  assert.deepEqual(Object.keys(issueLabel).sort(),codes.sort());
  assert.ok(Object.values(issueLabel).every(([what,next])=>what&&next));
  const sent=[...api('tax-ledger-reconciliation.service.ts').match(/limitations: \[([^\]]+)\]/)[1].matchAll(/'([A-Z_]+)'/g)].map(x=>x[1]);
  assert.deepEqual(Object.keys(limitationText),sent);
});
const bridge={register:'22.49',ledger:'26.11',difference:'-3.62',notPosted:'5.50',postedInAnotherMonth:'3.00',recordedInAnotherMonth:'2.00',notRecorded:'10.11',amountDifference:'-0.01'};
const report=(over={})=>({companyId:'c',month:'2026-04',currency:'THB',official:false,digest:'a'.repeat(64),vat:[{treatment:'VAT_INPUT',rows:[],bridge},{treatment:'VAT_OUTPUT',rows:[],bridge}],withholding:{paid:{rows:[]},received:{rows:[]}},otherIncome:{rows:[]},...over});
test('figures are shown only for the asked Company and month, and only when the bridge adds up',()=>{
  assert.equal(checkReport(report(),'c','2026-04').month,'2026-04');
  for(const bad of [{companyId:'other'},{month:'2026-05'},{official:true},{digest:'x'}])assert.throws(()=>checkReport(report(bad),'c','2026-04'),/not the figures/);
  for(const key of ['register','notRecorded','amountDifference'])assert.throws(()=>checkReport(report({vat:[{treatment:'VAT_INPUT',rows:[],bridge:{...bridge,[key]:'0.01'}},report().vat[1]]}),'c','2026-04'),/do not add up/);
  assert.throws(()=>checkReport(report({vat:[{treatment:'VAT_INPUT',rows:[],bridge:{...bridge,register:'22.4'}},report().vat[1]]}),'c','2026-04'),/could not be read/);
  assert.throws(()=>checkReport(report({otherIncome:{rows:[{issues:['NEW_CODE']}]}}),'c','2026-04'),/does not know/);
  assert.equal(bridgeLines.length,Object.keys(bridge).length);
});
test('a different report month is pointed out for the accountant without being called an error',()=>{
  const row={issues:[],record:{applies:true,reportMonth:'2026-05'},posted:{postingDate:'2026-04-30',tax:'7.00'}};
  assert.deepEqual([otherMonth(row),needsLooking(row)],[true,true]);
  assert.deepEqual([otherMonth({...row,record:{applies:true,reportMonth:'2026-04'}}),needsLooking({issues:[]}),needsLooking({issues:['NO_TAX_RECORD']})],[false,false,true]);
});
test('the screen only reads, and no menu or route opens it',()=>{
  const view=readFileSync(new URL('../accounting/tax-ledger-view.tsx',import.meta.url),'utf8');
  assert.doesNotMatch(view,/method: '(POST|PUT|PATCH|DELETE)'|useMutation/);
});
