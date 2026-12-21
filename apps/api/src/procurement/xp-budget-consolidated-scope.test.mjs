import assert from 'node:assert/strict';
import {test} from 'node:test';
import {matchesHeldConsolidatedSubmissionScope as matches} from './xp-budget-consolidated-scope.ts';
const company='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', other='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const a='11111111-1111-1111-1111-111111111111',b='22222222-2222-2222-2222-222222222222',
 c='33333333-3333-3333-3333-333333333333',d='44444444-4444-4444-4444-444444444444';
const line=(project,co=company)=>({allocationCompanyId:co,allocationProjectId:project});
test('complete historical revision union is retained although current lines span fewer projects',()=>{
 assert.equal(matches(company,[a,b,c],[c,a,b],[line(a),line(b),line(a)]),true);
});
test('missing, extra, substituted or duplicated project in locked family is denied',()=>{
 for(const observed of [[a,b],[a,b,d],[a,b,c,d],[a,b,b]])assert.equal(matches(company,[a,b,c],observed,[line(a),line(b)]),false);
 assert.equal(matches(company,[a,a],[a,a],[line(a),line(b)]),false);
});
test('single-current-project consolidated draft cannot be submitted',()=>{
 assert.equal(matches(company,[a,b,c],[a,b,c],[line(a),line(a)]),false);
 assert.equal(matches(company,[a],[a],[line(a)]),false);
});
test('foreign company, missing/mismatched allocation or unknown project fail closed',()=>{
 for(const current of [[line(a),line(b,other)],[line(a),line(null)],[line(a),line(d)],[],[line(a),line(b,null)]])
  assert.equal(matches(company,[a,b,c],[a,b,c],current),false);
 assert.equal(matches(company,[a,b,'invalid'],[a,b,'invalid'],[line(a),line(b)]),false);
});
