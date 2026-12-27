import test from 'node:test';
import assert from 'node:assert/strict';
import * as policy from '../admin/numbering-policy.ts';
const at=new Date('2026-04-15T00:00:00Z');
test('the approved document formats preview exactly with UTC tokens and literal prefixes',()=>{
  assert.deepEqual(policy.prepareSequenceConfig(' POYYMM-### ','MONTHLY','4',at),{ok:true,formatTemplate:'POYYMM-###',resetRule:'MONTHLY',startingValue:4,preview:'PO2604-004'});
  assert.equal(policy.prepareSequenceConfig('PAYYYMM-###','MONTHLY','1',at).preview,'PAY2604-001');
  assert.equal(policy.prepareSequenceConfig('XYYYYMM/##','YEARLY','123',at).preview,'X202604/123');
  assert.equal(policy.prepareSequenceConfig('XYY-MM-#','NONE','9',at).preview,'X26-04-9');
});
test('invalid values never produce a request or preview',()=>{
  for(const [template,rule,start,date] of [
    ['POYYMM','MONTHLY','1',at],['PO#-#','MONTHLY','1',at],['PO #','NONE','1',at],
    ['a'.repeat(120)+'#','NONE','1',at],['PO###','WEEKLY','1',at],
    ['PO###','NONE','1e3',at],['PO###','NONE','1.0',at],['PO###','NONE','0',at],
    ['PO###','NONE','2147483647',at],['PO###','NONE','',at],['PO###','NONE','1',new Date(NaN)]
  ]) assert.equal(policy.prepareSequenceConfig(template,rule,start,date).ok,false);
  const valid=policy.prepareSequenceConfig('PO###','NONE','2147483646',at);
  assert.equal(valid.ok,true);assert.equal(valid.preview,'PO2147483646');
});
test('the create payload trims only approved fields and never sends preview metadata',()=>{
  const result=policy.prepareSequenceCreate(' PURCHASE_ORDER ',' PO_DEFAULT ','POYYMM-###','MONTHLY','4',at);
  assert.deepEqual(result,{ok:true,body:{entityType:'PURCHASE_ORDER',sequenceCode:'PO_DEFAULT',formatTemplate:'POYYMM-###',resetRule:'MONTHLY',startingValue:4},preview:'PO2604-004'});
  for(const code of ['', 'PO DEFAULT', 'A'.repeat(81), '-PO'])assert.equal(policy.prepareSequenceCreate('PO',code,'PO###','NONE','1',at).ok,false);
});
test('only server-declared unused configuration can be edited; edit payload does not carry allocation counters',()=>{
  const row={configurationEditable:true,nextValue:1,lastPeriodKey:null,formatTemplate:'PO###',resetRule:'NONE'};
  assert.equal(policy.canEditSequence(row),true);
  for(const next of [{...row,configurationEditable:false},{...row,configurationEditable:undefined},{...row,nextValue:2},{...row,lastPeriodKey:'202604'}])assert.equal(policy.canEditSequence(next),false);
  assert.deepEqual(policy.prepareSequenceEdit(row,'POYYMM-###','MONTHLY',at),{ok:true,body:{formatTemplate:'POYYMM-###',resetRule:'MONTHLY'},preview:'PO2604-001'});
  assert.equal(policy.prepareSequenceEdit(row,'PO###','NONE',at).ok,false);
  assert.equal(policy.prepareSequenceEdit({...row,nextValue:2},'POYYMM-###','MONTHLY',at).ok,false);
});
