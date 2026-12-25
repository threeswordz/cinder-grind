import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){
 if(['./operational-gl-policy','./ledger-contract','./bank-normalized-csv','./bank-exact-candidate-core'].includes(specifier))return next(specifier+'.ts',context);
 return next(specifier,context);
}});
const {bankCommand,buildBankReview}=await import('../../../api/src/accounting/operational-bank-review.ts');
const {attachPaymentPeriodCoverage}=await import('../../../api/src/accounting/operational-payment-period-coverage.ts');
hook.deregister();
const {pinBankCommand,validateBankReview,createOperationalBankPort}=await import('../accounting/operational-bank-workbench.ts');
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const scope={companyId:id(1),userId:id(2)},projectId=id(3),periodId=id(4),snapshotPin='a'.repeat(64);
const p=(n,reference,amount='11.01',direction='OUTBOUND')=>({id:id(n),date:'2026-01-03',direction,amount,reference,method:'Transfer',updatedAt:'2026-01-03T00:00:00.000Z',approvedAt:'2026-01-03T00:00:00.000Z',createdBy:id(10),approvedBy:id(11)});
const sources=[p(5,'out'),p(6,'in','6.02','INBOUND'),p(7,'other','24.00')];
const h=items=>({scope:{companyId:scope.companyId,projectId,periodId,from:'2026-01-01',through:'2026-01-31',locked:false},snapshotPin,rows:items.map(x=>({paymentId:x.id,postingDate:x.date,amount:x.amount,direction:x.direction,state:'POSTED'}))});
const close=items=>({scope:{companyId:scope.companyId,periodId,from:'2026-01-01',through:'2026-01-31',closedAt:null},projectReviews:[{projectId,snapshotPin,approvedPayments:items.length,postedPayments:items.length}]});
const input={projectId,statementReference:'January statement',declaredAccountReference:'Declared label',openingSatang:'10000',closingSatang:'9402',
 bankCsv:'id,date,direction,satang,reference\r\nB1,2026-01-03,OUTBOUND,1101,out\r\nB2,2026-01-03,INBOUND,602,in\r\nB3,2026-01-03,OUTBOUND,99,"bank, fee"\r\n',paymentIds:[id(6),id(5)],expectedReviewPin:null};
const cmd=pinBankCommand(scope,close(sources),input);
const run=(c=cmd,s=sources)=>buildBankReview(bankCommand(c),h(s),s);
test('exact statement control, authoritative payment partition, exact recheck and held flags',()=>{
 const r=run();assert.equal(r.matches.length,2);assert.deepEqual(r.bankUnresolved,[{bankId:'B3',reason:'NO_EXACT_CANDIDATE'}]);assert.equal(r.totals.unselected.outflowSatang,'2400');
 assert.equal(r.totals.matched.netSatang,'-499');assert.equal(r.bankSettlementVerified,false);assert.equal(r.actualReconciliation,false);assert.equal(r.periodCloseAuthorized,false);
 assert.deepEqual(run({...cmd,expectedReviewPin:r.reviewPin}),r);
 for(const patch of [{statementReference:'Changed'},{bankCsv:cmd.bankCsv.replace('bank, fee','bank, charge')},{paymentIds:[]}])assert.throws(()=>run({...cmd,...patch,expectedReviewPin:r.reviewPin}),/CHANGED/);
 assert.throws(()=>run({...cmd,expectedHandoffPin:'b'.repeat(64)}),/CHANGED/);
 assert.throws(()=>run({...cmd,paymentIds:[id(99)]}),/HOLD/);
 assert.throws(()=>run({...cmd,expectedReviewPin:r.reviewPin},sources.map(x=>x.id===id(5)?{...x,reference:'updated'}:x)),/CHANGED/);
});
test('unselected duplicates cannot create a false match; missing references are not matched',()=>{
 const duplicate=[...sources,p(8,'out')];const r=run(cmd,duplicate);assert.equal(r.matches.length,1);assert.equal(r.bankUnresolved.find(x=>x.bankId==='B1').reason,'AMBIGUOUS');
 assert.equal(r.paymentUnresolved[0].reason,'AMBIGUOUS');assert.equal(validateBankReview(cmd,close(duplicate),r).matches.length,1);
 const missing=run({...cmd,bankCsv:cmd.bankCsv.replace('1101,out','1101,')});assert.equal(missing.bankUnresolved.find(x=>x.bankId==='B1').reason,'MISSING_REFERENCE');
 const none=run({...cmd,paymentIds:[]});assert.equal(none.matches.length,0);assert.equal(none.bankUnresolved.filter(e=>e.reason==='PAYMENT_NOT_SELECTED').length,2);
});
test('CSV syntax, dates, exact integer satang, duplicate IDs, balance and scope fail closed',()=>{
 for(const patch of [{closingSatang:'9403'},{openingSatang:'010000'},{bankCsv:cmd.bankCsv.replace('1101','11.01')},{bankCsv:cmd.bankCsv.replace('B2,','B1,')},{bankCsv:cmd.bankCsv.replace('2026-01-03','2026-02-03')},{bankCsv:cmd.bankCsv.replace('2026-01-03','2026-02-30')},{bankCsv:cmd.bankCsv.replace('"bank, fee"','"bank, fee')},{paymentIds:[id(5),id(5)]},{companyId:id(999)},{postingAuthorized:true}])assert.throws(()=>run({...cmd,...patch}),/INVALID|HOLD/);
});
test('client rejects inconsistent totals, invented matches, false authority, wrong scope and incomplete census',()=>{
 const r=run();assert.equal(validateBankReview(cmd,close(sources),r).matches.length,2);
 for(const patch of [{bankSettlementVerified:true},{actualReconciliation:true},{scope:{...r.scope,companyId:id(99)}},{payments:r.payments.slice(1)},{matches:[...r.matches,{bankId:'B3',paymentId:id(7)}]},{totals:{...r.totals,project:{...r.totals.project,count:2}}},{bankUnresolved:[]}])assert.throws(()=>validateBankReview(cmd,close(sources),{...r,...patch}),/INVALID/);
});
test('HTTP port is identity-bound and rechecks exact evidence without cache',async()=>{
 const calls=[],r=run(),port=createOperationalBankPort(async(path,opts)=>{calls.push({path,opts});return {data:r};},scope);
 const result=await port(scope,close(sources),cmd);await port(scope,close(sources),{...cmd,expectedReviewPin:result.reviewPin});
 assert.equal(calls[0].path,'/accounting/operational/close/bank/review');assert.equal(calls[0].opts.cache,'no-store');assert.deepEqual(JSON.parse(calls[0].opts.body),cmd);
 await assert.rejects(port({...scope,userId:id(9)},close(sources),cmd),/INVALID/);
});

test('independent condition binds all approved payment IDs and exposes uncovered dates without posting authority',()=>{
 const prior=id(70),review={scope:{...h(sources).scope,through:'2026-03-31',from:'2026-03-01'},counts:{approvedPayments:1},openingReconciliation:{periods:[{periodId:prior,from:'2026-01-01',through:'2026-01-31'}]},blockers:[],reviewPin:'1'.repeat(64)};
 const facts=[{...sources[0],companyId:scope.companyId,projectId,currency:'THB'},{...sources[1],companyId:scope.companyId,projectId,currency:'THB',date:'2026-03-01'},{...sources[2],companyId:scope.companyId,projectId,currency:'THB',date:'2026-02-01'}],members=new Map([[prior,[id(5)]],[periodId,[id(6)]]]);
 const r=attachPaymentPeriodCoverage(review,facts,members);
 assert.equal(r.paymentCoverage.coveredCount,2);assert.equal(r.paymentCoverage.unassignedCount,1);assert.equal(r.paymentCoverage.unassignedOutbound,'24.00');assert.equal(r.paymentCoverage.periodAssignmentAuthorized,false);assert.ok(r.blockers.includes('PAYMENT_DATES_OUTSIDE_RECORDED_PERIODS'));
 assert.throws(()=>attachPaymentPeriodCoverage(review,facts.slice(1),members),/HOLD/);
 assert.throws(()=>attachPaymentPeriodCoverage(review,[...facts,{...facts[2]}],members),/HOLD/);
 assert.notEqual(attachPaymentPeriodCoverage(review,[...facts.slice(0,2),{...facts[2],amount:'24.01'}],members).reviewPin,r.reviewPin);
});
