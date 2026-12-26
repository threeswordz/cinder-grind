import assert from 'node:assert/strict';
import test from 'node:test';
import {chequeActions,chequeCommandInput,chequePrepareInput,chequeToday} from '../../dist/finance/payment-cheque-contract.js';
const id='11111111-1111-4111-8111-111111111111';
const prepare={requestKey:id,bankName:' Bank  One ',accountNumber:'12-34 5',chequeNumber:'0001',chequeDate:'2026-01-05'};
test('preparation normalizes the account and refuses caller money or payee',()=>{
 const row=chequePrepareInput(prepare);assert.deepEqual([row.bankName,row.accountNumber,row.chequeNumber,row.replacesChequeId],['Bank One','12345','0001',null]);
 for(const change of [{amount:'1'},{payeeName:'x'},{chequeNumber:'12A'},{accountNumber:'12'},{chequeDate:'2026-02-30'}])assert.throws(()=>chequePrepareInput({...prepare,...change}));
});
test('each action requires exactly its own evidence and fields',()=>{
 const extra={SIGN:{},DELIVER:{recipientName:'R',date:'2026-01-05'},CLEAR:{date:'2026-01-05'},RETURN:{reason:'r'},CANCEL:{reason:'r'}};
 for(const [action,rule] of Object.entries(chequeActions)){
  const evidence=rule.evidence.map(kind=>({kind,documentId:id})),body={requestKey:id,expectedVersion:1,evidence,...extra[action]};
  const run=change=>chequeCommandInput(action,{...body,...change},'2026-01-05');
  assert.equal(run({}).evidence.length,rule.evidence.length);
  assert.deepEqual(run({evidence:evidence.toReversed()}),run({}));
  for(const change of [{evidence:[...evidence,{kind:'OTHER',documentId:id}]},{expectedVersion:0},{state:'CLEARED'},...(evidence.length?[{evidence:[]},{evidence:evidence.map(e=>({...e,kind:'OTHER'}))}]:[])])assert.throws(()=>run(change));
 }
 assert.throws(()=>chequeCommandInput('CLEAR',{requestKey:id,expectedVersion:1,date:'2026-01-06',evidence:chequeActions.CLEAR.evidence.map(kind=>({kind,documentId:id}))},'2026-01-05'));
});
test('today follows the Thai calendar',()=>{assert.equal(chequeToday(new Date('2026-01-05T17:00:00Z')),'2026-01-06');assert.equal(chequeToday(new Date('2026-01-05T16:59:59Z')),'2026-01-05');});
