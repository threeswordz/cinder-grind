import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const hooks=registerHooks({resolve(s,c,n){if(c.parentURL?.endsWith('.ts')&&s.startsWith('.')&&!/\.[mc]?[jt]s$/.test(s))return n(s+'.ts',c);return n(s,c);}});
const {calculateConfirmedMonthlyAllowances:calculate}=await import('./hr-payroll-confirmed-monthly-allowances.ts');
hooks.deregister();
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const [companyId,employeeId,employmentRevisionId,entitlementRevisionId,approvalInstanceId,payoutId]=Array.from({length:6},(_,i)=>id(i+1));
const e={companyId,employeeId,employmentRevisionId,entitlementRevisionId,approvalInstanceId,position:'MANAGER',effectiveFrom:'2026-11-01',effectiveThrough:null,
 earnedMonth:'2026-11',scheduledPayDate:'2026-12-05',approvalState:'APPROVED',policySource:'DEC-049-2026-11-17-SECTION-1'};
const run=(rows=[e],prior=[],period='2026-11-16')=>calculate(companyId,employeeId,period,rows,prior);
test('all seven Owner-approved monthly role rates; dashes omit lines, two allowances do not imply other additions',()=>{
 const cases=[['MANAGER',['2000.00']],['HEAD_FOREMAN',['1000.00']],['FOREMAN',['300.00']],['STOREKEEPER',['500.00']],['PICKUP_DRIVER',['300.00','600.00']],['SIX_WHEEL_DRIVER',['300.00','1000.00']],['EXCAVATOR_OPERATOR',['1000.00']]];
 for(const [position,amounts] of cases){
  const r=run([{...e,position}]);assert.equal(r.state,'CONFIRMED_FIXED_MONTHLY_ALLOWANCES_CALCULATED');
  assert.deepEqual(r.lines.map(l=>l.amountTHB),amounts);
  assert.equal(r.totalTHB,amounts.reduce((n,s)=>n+Number(s),0).toFixed(2));
  assert.equal(r.calculationAdmission,false);assert.equal(r.postingAuthorized,false);
  assert.match(r.evidencePin,/^[0-9a-f]{64}$/);
 }
});
test('only the approved 5th-date period computes, never infer a bank holiday shift',()=>{
 assert.equal(run([e],[],'2026-11-01').state,'MONTHLY_ALLOWANCE_NOT_DUE_THIS_PERIOD');
 assert.equal(run([{...e,scheduledPayDate:'2026-12-04'}]).reason,'MONTHLY_ALLOWANCE_ENTITLEMENT_HOLD');
 assert.equal(run([{...e,scheduledPayDate:'2027-01-05'}]).state,'MONTHLY_ALLOWANCE_NOT_DUE_THIS_PERIOD');
});
test('missing/stacked or partially effective entitlements hold; no defaults or inferred proration',()=>{
 for(const rows of [[],[e,e],[e,{...e,position:'FOREMAN'}]])assert.equal(run(rows).reason,'MONTHLY_ALLOWANCE_EXACT_ENTITLEMENT_REQUIRED');
 for(const partial of [{effectiveFrom:'2026-11-02'},{effectiveThrough:'2026-11-29'}])
  assert.equal(run([{...e,...partial}]).reason,'MONTHLY_ALLOWANCE_PARTIAL_EFFECTIVITY_HOLD');
 for(const invalid of [{position:'OTHER'},{approvalState:'SUBMITTED'},{policySource:'UNAPPROVED'},{companyId:id(8)},{earnedMonth:'2026-13'},{employmentRevisionId:'unknown'}])
  assert.equal(run([{...e,...invalid}]).reason,'MONTHLY_ALLOWANCE_ENTITLEMENT_HOLD');
});
test('duplicate/foreign payout evidence holds; a prior different month cannot duplicate the selected allowance',()=>{
 const prior={companyId,employeeId,earnedMonth:e.earnedMonth,kind:'TELEPHONE',payoutId};
 assert.equal(run([e],[prior]).reason,'MONTHLY_ALLOWANCE_ALREADY_PAID_HOLD');
 assert.equal(run([e],[prior,prior]).reason,'MONTHLY_ALLOWANCE_DUPLICATE_PAYOUT_HOLD');
 assert.equal(run([e],[{...prior,employeeId:id(7)}]).reason,'MONTHLY_ALLOWANCE_PAYOUT_SCOPE_HOLD');
 assert.equal(run([e],[{...prior,earnedMonth:'2026-10'}]).state,'CONFIRMED_FIXED_MONTHLY_ALLOWANCES_CALCULATED');
});
test('calculation deterministic, pins change for separate retained revision',()=>{
 assert.deepEqual(run(),run());assert.notEqual(run().evidencePin,run([{...e,entitlementRevisionId:id(12)}]).evidencePin);
});


const authorHooks=registerHooks({resolve(s,c,n){if(c.parentURL?.endsWith('.ts')&&s.startsWith('.')&&!/\.[mc]?[jt]s$/.test(s))return n(s+'.ts',c);return n(s,c);}});
const {decodeAllowanceAuthoringCommand:decodeAuthor,decodeAllowancePayload:decodePrivate,createOwnedMonthlyAllowanceAuthoring:createAuthor,decodeAllowanceBatchCommand:decodeBatch,createOwnedMonthlyAllowanceBatchAuthoring:createBatch,decodeAllowanceCheckerBatch:decodeChecker,createOwnedMonthlyAllowanceBatchChecker:createChecker}=await import('./hr-payroll-allowance-authoring.ts');
authorHooks.deregister();
const privatePayload={position:'PICKUP_DRIVER',historyEvidenceReference:'Disposable reviewed history',historyCompleteForEarnedMonth:true,priorPayouts:[]};
const authorCommand={fixture:'DISPOSABLE_HR_ALLOWANCE_AUTHORING_ONLY',actorId:id(7),companyId,employeeId,employmentRevisionId,
 earnedMonth:'2026-11',scheduledPayDate:'2026-12-05',effectiveFrom:'2026-11-01',effectiveThrough:null,payload:privatePayload};
test('authoring accepts only an explicit full-month command and copies private payout evidence before asynchronous custody',()=>{
 const evidence={earnedMonth:'2026-11',kind:'TELEPHONE',payoutId};
 const original={...authorCommand,payload:{...privatePayload,priorPayouts:[evidence]}};
 const decoded=decodeAuthor(original);
 original.payload.position='MANAGER'; evidence.payoutId=id(44);
 assert.equal(decoded.payload.position,'PICKUP_DRIVER');assert.equal(decoded.payload.priorPayouts[0].payoutId,payoutId);
 for(const patch of [{scheduledPayDate:'2027-01-05'},{scheduledPayDate:'2026-12-04'},{effectiveFrom:'2026-11-02'},{effectiveThrough:'2026-11-29'}])
  assert.throws(()=>decodeAuthor({...authorCommand,...patch}),/HR_ALLOWANCE_AUTHORING_PERIOD_HOLD/);
 for(const patch of [{earnedMonth:'2026-13'},{actorId:'unknown'},{extra:1},{effectiveFrom:'2026-11-00'}])
  assert.throws(()=>decodeAuthor({...authorCommand,...patch}),/HR_ALLOWANCE_AUTHORING_COMMAND_HOLD/);
 assert.throws(()=>decodeAuthor({...authorCommand,payload:undefined}),/MONTHLY_ALLOWANCE_SOURCE_PAYLOAD_HOLD/);
});
test('authoring/readback private schema rejects default/incomplete history, unknown/extra fields and duplicate prior component',()=>{
 const valid={earnedMonth:'2026-11',kind:'TELEPHONE',payoutId};
 for(const patch of [{position:'OTHER'},{historyCompleteForEarnedMonth:false},{historyEvidenceReference:'   '},{allowanceRate:900},
   {priorPayouts:[valid,valid]},{priorPayouts:[{...valid,earnedMonth:'2026-10'}]},{priorPayouts:[{...valid,amount:5}]},{priorPayouts:[{...valid,payoutId:'bad'}]}])
  assert.throws(()=>decodePrivate({...privatePayload,...patch},'2026-11'),/MONTHLY_ALLOWANCE_SOURCE_PAYLOAD_HOLD/);
 assert.deepEqual(decodePrivate({...privatePayload,priorPayouts:[valid]},'2026-11').priorPayouts,[valid]);
});
test('owned writer rejects non-test construction and wrong database identity before authority or source access',async()=>{
 const env={node:process.env.NODE_ENV,native:process.env.HR_PAYROLL_NATIVE_TEST};
 const restore=(k,v)=>v===undefined?delete process.env[k]:process.env[k]=v;
 try{
  process.env.NODE_ENV='production';process.env.HR_PAYROLL_NATIVE_TEST='YES';
  assert.throws(()=>createAuthor({},'a'.repeat(32),{}, {}, {}),/HR_PAYROLL_NATIVE_NOT_ADMITTED/);
  process.env.NODE_ENV='test';let queried=0;
  const denied=()=>{throw Error('unexpected effect');};
  const client={$transaction:async f=>f({$queryRaw:async()=>{queried++;return [{name:'retained',role:'erp_ci',identity:'a'.repeat(32),version:'170011',host:'127.0.0.1',port:55432,isolation:'serializable',readOnly:'off'}]}})};
  await assert.rejects(createAuthor(client,'a'.repeat(32),{seal:denied},{start:denied},{company:denied})(authorCommand),/HR_PAYROLL_NATIVE_IDENTITY_HOLD/);
  assert.equal(queried,1);
 }finally{restore('NODE_ENV',env.node);restore('HR_PAYROLL_NATIVE_TEST',env.native);}
});
test('owned writer uses one serializable transaction, exact scope, encryption before approval and insert; duplicate and stale stop before any effect',async()=>{
 const env={node:process.env.NODE_ENV,native:process.env.HR_PAYROLL_NATIVE_TEST};
 const restore=(k,v)=>v===undefined?delete process.env[k]:process.env[k]=v;
 try{
  process.env.NODE_ENV='test';process.env.HR_PAYROLL_NATIVE_TEST='YES';
  let duplicate=false,stale=false,memberAllowed=true;
  const calls=[];
  const tx={user:{findFirst:async()=>({id:authorCommand.actorId})},
   $queryRaw:async(parts)=>{
    const sql=parts.join('?');
    if(sql.includes('current_database'))return [{name:'erp_hr_payroll_r15_'+'a'.repeat(32),role:'erp_ci',identity:'a'.repeat(32),version:'170011',host:'127.0.0.1',port:55432,isolation:'serializable',readOnly:'off'}];
    if(sql.includes('FOR UPDATE OF h'))return [{revisionId:stale?id(99):employmentRevisionId,version:1,currentVersion:1,projectId:null,employmentStart:'2026-01-01',employmentEnd:null}];
    assert.match(sql,/hr_payroll_allowance_sources/);return duplicate?[{id:id(55)}]:[];
   },
   $executeRaw:async(parts,...values)=>{calls.push('insert');assert.match(parts.join('?'),/INSERT INTO public.hr_payroll_allowance_sources/);assert.equal(values.at(-1),'test sealed ciphertext');return 1;}
  };
  const client={$transaction:async(f,options)=>{assert.equal(options.isolationLevel,'Serializable');return f(tx);}};
  const crypto={seal:(bytes,binding)=>{calls.push('seal');assert.deepEqual(JSON.parse(bytes),privatePayload);assert.equal(binding.companyId,companyId);assert.equal(binding.employeeId,employeeId);assert.equal(binding.category,'payroll-allowance');return 'test sealed ciphertext';}};
  const approval={start:async(input,t)=>{calls.push('approval');assert.equal(t,tx);assert.equal(input.companyId,companyId);assert.equal(input.entityType,'HR_PAYROLL_ALLOWANCE_SOURCE');return {id:approvalInstanceId};}};
  const authority={company:async(t,a,s)=>t===tx&&a===authorCommand.actorId&&s.companyId===companyId,
    employee:async(t,a,s)=>t===tx&&a===authorCommand.actorId&&s.employeeId===employeeId,
    member:async(t,a,s)=>memberAllowed&&t===tx&&a===authorCommand.actorId&&s.projectId===null};
  const submit=createAuthor(client,'a'.repeat(32),crypto,approval,authority);
  const receipt=await submit(authorCommand);
  assert.deepEqual(calls,['seal','approval','insert']);assert.equal(receipt.state,'MONTHLY_ALLOWANCE_SUBMITTED');assert.equal(receipt.version,1);assert.equal(receipt.postingAuthorized,false);
  assert.doesNotMatch(JSON.stringify(receipt),/PICKUP_DRIVER|reviewed history|sealed ciphertext/);
  calls.length=0;duplicate=true;
  await assert.rejects(submit(authorCommand),/HR_ALLOWANCE_AUTHORING_DUPLICATE_HOLD/);
  duplicate=false;stale=true;
  await assert.rejects(submit(authorCommand),/HR_ALLOWANCE_AUTHORING_EMPLOYMENT_HOLD/);
  stale=false;memberAllowed=false;
  await assert.rejects(submit(authorCommand),/HR_ALLOWANCE_AUTHORING_DENIED/);
  assert.deepEqual(calls,[]);
 }finally{restore('NODE_ENV',env.node);restore('HR_PAYROLL_NATIVE_TEST',env.native);}
});

const batchCommand=commands=>({fixture:'DISPOSABLE_HR_ALLOWANCE_BATCH_AUTHORING_ONLY',commands});
const secondAuthor={...authorCommand,employeeId:id(21),employmentRevisionId:id(22)};
test('batch commands are copied, bounded, same actor/Company/month and unique employee, with canonical order',()=>{
 const copy={...secondAuthor,payload:{...privatePayload,priorPayouts:[]}};
 const decoded=decodeBatch(batchCommand([copy,authorCommand]));
 copy.payload.position='MANAGER';
 assert.deepEqual(decoded.map(r=>r.employeeId),[employeeId,secondAuthor.employeeId]);
 assert.equal(decoded[1].payload.position,'PICKUP_DRIVER');
 for(const commands of [[],Array(51).fill(authorCommand),[authorCommand,authorCommand],
  [authorCommand,{...secondAuthor,companyId:id(35)}],[authorCommand,{...secondAuthor,actorId:id(33)}],
  [authorCommand,{...secondAuthor,earnedMonth:'2026-10',effectiveFrom:'2026-10-01',scheduledPayDate:'2026-11-05'}]])
  assert.throws(()=>decodeBatch(batchCommand(commands)),/HR_ALLOWANCE_AUTHORING_BATCH_HOLD/);
});
test('batch starts one owned transaction and prevents partial success on late scope denial',async()=>{
 const previous=[process.env.NODE_ENV,process.env.HR_PAYROLL_NATIVE_TEST];
 try{
  process.env.NODE_ENV='test';process.env.HR_PAYROLL_NATIVE_TEST='YES';
  let deny=true,transactions=0;const stored=[],order=[];
  const client={$transaction:async(work,opts)=>{
   transactions++;assert.equal(opts.isolationLevel,'Serializable');const pending=[];
   const tx={user:{findFirst:async()=>({id:authorCommand.actorId})},
    $queryRaw:async(parts,...values)=>{
     const sql=parts.join('?');
     if(sql.includes('current_database'))return [{name:'erp_hr_payroll_r15_'+'a'.repeat(32),role:'erp_ci',identity:'a'.repeat(32),version:'170011',host:'127.0.0.1',port:55432,isolation:'serializable',readOnly:'off'}];
     if(sql.includes('FOR UPDATE OF h')){const c=values[1]===employeeId?authorCommand:secondAuthor;order.push(c.employeeId);return [{revisionId:c.employmentRevisionId,version:1,currentVersion:1,projectId:null,employmentStart:'2026-01-01',employmentEnd:null}];}
     return [];
    },
    $executeRaw:async(parts,...values)=>{pending.push(values[2]);return 1;}
   };
   const receipts=await work(tx);stored.push(...pending);return receipts;
  }};
  const authority={company:async()=>true,employee:async()=>true,member:async(tx,actor,scope)=>!deny||scope.employeeId!==secondAuthor.employeeId};
  const submit=createBatch(client,'a'.repeat(32),{seal:()=> 'sealed'},{start:async()=>({id:approvalInstanceId})},authority);
  await assert.rejects(submit(batchCommand([secondAuthor,authorCommand])),/HR_ALLOWANCE_AUTHORING_DENIED/);
  assert.equal(transactions,1);assert.deepEqual(stored,[]);assert.deepEqual(order,[employeeId,secondAuthor.employeeId]);
  deny=false;const result=await submit(batchCommand([secondAuthor,authorCommand]));
  assert.equal(transactions,2);assert.deepEqual(stored,[employeeId,secondAuthor.employeeId]);
  assert.deepEqual(result.sources.map(r=>r.employeeId),stored);assert.equal(result.postingAuthorized,false);
  assert.doesNotMatch(JSON.stringify(result),/sealed|PICKUP_DRIVER|Disposable reviewed history/);
 }finally{for(const [i,k] of ['NODE_ENV','HR_PAYROLL_NATIVE_TEST'].entries())if(previous[i]===undefined)delete process.env[k];else process.env[k]=previous[i];}
});

test('selected allowance checker command pins employee, immutable source, reciprocal approval and version',()=>{
 const selection={employeeId,sourceId:entitlementRevisionId,approvalInstanceId,version:1};
 const second={employeeId:id(101),sourceId:id(102),approvalInstanceId:id(103),version:1};
 const command={fixture:'DISPOSABLE_HR_ALLOWANCE_BATCH_CHECKER_ONLY',checkerId:id(99),companyId,earnedMonth:'2026-11',selections:[second,selection]};
 assert.deepEqual(decodeChecker(command).selections,[selection,second]);
 for(const selections of [[],[selection,selection],[selection,{...second,sourceId:selection.sourceId}],[selection,{...second,approvalInstanceId:selection.approvalInstanceId}],
  [{...selection,version:2}],[{...selection,makerId:id(100)}],Array(1)])
  assert.throws(()=>decodeChecker({...command,selections}),/HR_ALLOWANCE_CHECKER_BATCH_HOLD/);
 assert.throws(()=>decodeChecker({...command,earnedMonth:'2026-13'}),/HR_ALLOWANCE_CHECKER_BATCH_HOLD/);
 assert.throws(()=>createChecker({},'invalid',{},{}),/HR_PAYROLL_NATIVE_NOT_ADMITTED/);
});
