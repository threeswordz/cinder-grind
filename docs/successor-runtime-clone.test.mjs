import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {statePin} from './successor-phase-b3-recovery.mjs';
import {admit,validateCloneIdentity,verifyRuntimeResult,target,confirmation,verifyFinalB3,verifyCloneSchema,resolveInputPaths,deferredScopeFetch,redactedProbeCodes} from './successor-runtime-clone.mjs';
import {candidate,planSha} from './successor-phase-b1-upgrade.mjs';
const receipt=()=>({status:'SUCCESSOR_PHASE_B3_DATA_RESTORE_VERIFIED',candidate,planSha256:planSha,migrations:191,businessTables:187,allMigrationRowsPreserved:true,storageVerified:true,sourcePreserved:true,upgradePreserved:true,distinctCluster:true,actualRestoreVerified:true,applicationStartupVerified:false,scopedHttpAuthorizationVerified:false,productionAuthorized:false});
test('requires new runtime authorization',()=>assert.throws(()=>admit(receipt(),{},{},{},'wrong'),/CONFIRMATION/));
test('refuses pending B3',()=>assert.throws(()=>admit({...receipt(),actualRestoreVerified:false},{},{},{},confirmation),/B3_FLAG/));
test('refuses blocked B3',()=>assert.throws(()=>admit({...receipt(),status:'SUCCESSOR_PHASE_B3_BLOCKED'},{},{},{},confirmation),/B3_RECEIPT/));
for(const [k,v] of [['sourcePreserved',false],['upgradePreserved',false],['distinctCluster',false],['productionAuthorized',true],['applicationStartupVerified',true],['scopedHttpAuthorizationVerified',true]])test('reject '+k,()=>assert.throws(()=>admit({...receipt(),[k]:v},{},{},{},confirmation),/B3_FLAG/));
test('rejects unbound manifest',()=>assert.throws(()=>admit(receipt(),{},{},{},confirmation),/STATE_PIN/));
const fixture=()=>[{cluster:'1',oid:100,database:'original',role:'original_role'},{cluster:'2',oid:101,database:'a',role:'a_role'},{cluster:'3',oid:102,database:'b',role:'b_role'},{cluster:'4',oid:103,database:'m7_restore_'+target.runId,role:'m7_restore_role_'+target.runId}];
test('accept four independent database identities',()=>validateCloneIdentity(...fixture()));
for(const [i,k] of [[0,'cluster'],[1,'cluster'],[2,'cluster'],[0,'database'],[1,'role'],[2,'database']])test('reject clone '+i+' '+k+' alias',()=>{const a=fixture();a[3][k]=a[i][k];assert.throws(()=>validateCloneIdentity(...a),/CLONE_ALIAS/);});
test('reject unpinned clone name',()=>{const a=fixture();a[3].database='other';assert.throws(()=>validateCloneIdentity(...a),/CLONE_NAME/);});
const proof=()=>({status:'M7_AUTHENTICATED_EVIDENCE_PASS',sessionProof:{newRevokedSessions:4,newAudits:1,activeSessions:0}});
const extra=()=>({successorRoutesAbsent:4,restrictedAttendanceDenied:4,anonymousAttendanceDenied:1});
test('accept exact runtime proof',()=>verifyRuntimeResult(proof(),extra()));
for(const [k,v] of [['newRevokedSessions',3],['newAudits',2],['activeSessions',1]])test('reject session proof '+k,()=>{const p=proof();p.sessionProof[k]=v;assert.throws(()=>verifyRuntimeResult(p,extra()),/HTTP_PROOF/);});
test('reject missing scoped route evidence',()=>{const e=extra();e.successorRoutesAbsent=3;assert.throws(()=>verifyRuntimeResult(proof(),e));});
test('reject missing restricted HR denial',()=>{const e=extra();e.restrictedAttendanceDenied=3;assert.throws(()=>verifyRuntimeResult(proof(),e));});
test('reject missing anonymous denial',()=>{const e=extra();e.anonymousAttendanceDenied=0;assert.throws(()=>verifyRuntimeResult(proof(),e));});

const observed=[
  [
    "gl_accounts_account_type_check",
    "CHECK (((account_type)::text = ANY ((ARRAY['ASSET'::character varying, 'LIABILITY'::character varying, 'EQUITY'::character varying, 'REVENUE'::character varying, 'EXPENSE'::character varying])::text[])))",
    "CHECK (((account_type)::text = ANY (ARRAY[('ASSET'::character varying)::text, ('LIABILITY'::character varying)::text, ('EQUITY'::character varying)::text, ('REVENUE'::character varying)::text, ('EXPENSE'::character varying)::text])))",
    ","
  ],
  [
    "gl_journal_lines_side_check",
    "CHECK (((side)::text = ANY ((ARRAY['DEBIT'::character varying, 'CREDIT'::character varying])::text[])))",
    "CHECK (((side)::text = ANY (ARRAY[('DEBIT'::character varying)::text, ('CREDIT'::character varying)::text])))",
    ""
  ],
  [
    "hr_actual_overtime_evidence_check",
    "CHECK ((((requested_minutes >= 1) AND (requested_minutes <= 1440)) AND ((actual_minutes >= 0) AND (actual_minutes <= 1440))))",
    "CHECK (((requested_minutes >= 1) AND (requested_minutes <= 1440) AND ((actual_minutes >= 0) AND (actual_minutes <= 1440))))",
    ","
  ],
  [
    "hr_attendance_revisions_values",
    "CHECK (((version > 0) AND ((state)::text = ANY ((ARRAY['DRAFT'::character varying, 'SUBMITTED'::character varying, 'RETURNED'::character varying])::text[])) AND ((action)::text = ANY ((ARRAY['CREATE'::character varying, 'EDIT'::character varying, 'SUBMIT'::character varying, 'RETURN'::character varying, 'RESUBMIT'::character varying, 'HR_CORRECT'::character varying, 'OFFICE_SAVE'::character varying])::text[])) AND ((reason IS NULL) OR (length(btrim((reason)::text)) > 0)) AND (((action)::text <> ALL ((ARRAY['EDIT'::character varying, 'RETURN'::character varying, 'HR_CORRECT'::character varying, 'OFFICE_SAVE'::character varying])::text[])) OR (reason IS NOT NULL))))",
    "CHECK (((version > 0) AND ((state)::text = ANY (ARRAY[('DRAFT'::character varying)::text, ('SUBMITTED'::character varying)::text, ('RETURNED'::character varying)::text])) AND ((action)::text = ANY (ARRAY[('CREATE'::character varying)::text, ('EDIT'::character varying)::text, ('SUBMIT'::character varying)::text, ('RETURN'::character varying)::text, ('RESUBMIT'::character varying)::text, ('HR_CORRECT'::character varying)::text, ('OFFICE_SAVE'::character varying)::text])) AND ((reason IS NULL) OR (length(btrim((reason)::text)) > 0)) AND (((action)::text <> ALL (ARRAY[('EDIT'::character varying)::text, ('RETURN'::character varying)::text, ('HR_CORRECT'::character varying)::text, ('OFFICE_SAVE'::character varying)::text])) OR (reason IS NOT NULL))))",
    ""
  ],
  [
    "hr_work_request_days_check",
    "CHECK ((((leave_portion IS NOT NULL) AND ((leave_portion)::text = ANY ((ARRAY['FULL_DAY'::character varying, 'HALF_AM'::character varying, 'HALF_PM'::character varying])::text[])) AND (requested_overtime_minutes IS NULL)) OR ((leave_portion IS NULL) AND (requested_overtime_minutes IS NOT NULL) AND ((requested_overtime_minutes >= 1) AND (requested_overtime_minutes <= 1440)))))",
    "CHECK ((((leave_portion IS NOT NULL) AND ((leave_portion)::text = ANY (ARRAY[('FULL_DAY'::character varying)::text, ('HALF_AM'::character varying)::text, ('HALF_PM'::character varying)::text])) AND (requested_overtime_minutes IS NULL)) OR ((leave_portion IS NULL) AND (requested_overtime_minutes IS NOT NULL) AND ((requested_overtime_minutes >= 1) AND (requested_overtime_minutes <= 1440)))))",
    ""
  ],
  [
    "hr_work_request_revisions_operation_check",
    "CHECK (((operation)::text = ANY ((ARRAY['REQUEST'::character varying, 'CORRECTION'::character varying, 'CANCELLATION'::character varying])::text[])))",
    "CHECK (((operation)::text = ANY (ARRAY[('REQUEST'::character varying)::text, ('CORRECTION'::character varying)::text, ('CANCELLATION'::character varying)::text])))",
    ","
  ],
  [
    "hr_work_requests_kind_check",
    "CHECK (((kind)::text = ANY ((ARRAY['LEAVE'::character varying, 'OVERTIME'::character varying])::text[])))",
    "CHECK (((kind)::text = ANY (ARRAY[('LEAVE'::character varying)::text, ('OVERTIME'::character varying)::text])))",
    ""
  ]
];
const tables=['gl_accounts','gl_journal_lines','hr_actual_overtime_evidence','hr_attendance_revisions','hr_work_request_days','hr_work_request_revisions','hr_work_requests'];
const catalog=(index)=>observed.map((x,i)=>({name:x[0],table:tables[i],type:'c',validated:true,local:true,inherited:0,noinherit:false,definition:x[index]}));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sourcePin='3d6ddcccb3464cce719c644d95becab39586bdea58a1c090590157cfabddcd00',restoredPin='79ebaf7d0ad915f596619944fb9f23f8abe7b621385f43b84fa995391f1dd8c2';
const finalFixture=()=>{
 const blocked={status:'SUCCESSOR_PHASE_B3_BLOCKED',phase:'COMPARE',reason:'ASSERTION_MISMATCH',claimed:true,automaticRetryAllowed:false,productionAuthorized:false};
 const attempt={planSha,statePin,source:'a'.repeat(64),automaticRetryAllowed:false},capture={schema:sourcePin};
 const b3={...receipt(),phase:'COMPLETE',planSha,statePin,manifestSha256:'a1d84c8abda4f6e40b3a9ff18e23b0902bcd0509b28863b2fe50edff7df60f47',sourceStateVerified:true,semanticEquivalenceVerified:true,directCatalogDefinitionsVerified:true,checkCount:7,documentsVerified:16,hrAttachmentsDecrypted:1,documentProof:{count:16,decrypted:1,digest:'c'.repeat(64)},comparison:{matches:Object.fromEntries(['businessRows','migrationHistory','historicalMigrationRows','allMigrationRows','schema','storage','documents','quiescence','distinctDatabase'].map(k=>[k,true])),mismatchDomains:[]},schema:sourcePin,sourceSchemaSha256:sourcePin,restoredSchemaSha256:restoredPin,rawRestoredState:'a'.repeat(64),restoredState:'b'.repeat(64),directCheckDefinitions:{source:catalog(1),restored:catalog(2)},blockedReceiptSha256:hash(blocked),attemptReceiptSha256:hash(attempt),captureReceiptSha256:hash(capture)};
 return [b3,blocked,attempt,capture];
};
test('accept exact recovered catalog and bound original receipts',()=>verifyFinalB3(...finalFixture()));
for(const [label,change] of [['phase',f=>f[0].phase='COMPARE_B'],['plan',f=>f[0].planSha='wrong'],['state',f=>f[0].statePin='wrong'],['manifest',f=>f[0].manifestSha256='wrong'],['direct flag',f=>f[0].directCatalogDefinitionsVerified=false],['domain false',f=>f[0].comparison.matches.schema=false],['extra domain',f=>f[0].comparison.matches.extra=true],['mismatch',f=>f[0].comparison.mismatchDomains.push('schema')],['blocked drift',f=>f[1].reason='OTHER'],['attempt drift',f=>f[2].source='b'.repeat(64)],['capture drift',f=>f[3].extra=true],['source pin',f=>f[0].sourceSchemaSha256='a'.repeat(64)],['raw pin',f=>f[0].restoredSchemaSha256='a'.repeat(64)],['catalog drift',f=>f[0].directCheckDefinitions.restored[0].definition+=' '],['source catalog drift',f=>f[0].directCheckDefinitions.source[0].definition+=' '],['count',f=>f[0].documentsVerified=15]])test('reject final receipt '+label,()=>{const f=finalFixture();change(f);assert.throws(()=>verifyFinalB3(...f));});
test('clone exact raw and corrected schema with direct definitions',()=>{const [b3]=finalFixture(),raw=observed.map(x=>'    CONSTRAINT '+x[0]+' '+x[2]+x[3]).join('\n'),source=observed.map(x=>'    CONSTRAINT '+x[0]+' '+x[1]+x[3]).join('\n'),digest=x=>x===raw?restoredPin:x===source?sourcePin:'different';verifyCloneSchema(raw,'role',catalog(2),b3,digest);assert.throws(()=>verifyCloneSchema(raw+'\nEXTRA','role',catalog(2),b3,digest));assert.throws(()=>verifyCloneSchema(raw,'role',catalog(1),b3,digest));assert.throws(()=>verifyCloneSchema(raw,'role',catalog(2),b3,x=>x===raw?restoredPin:'different'));assert.throws(()=>verifyCloneSchema(raw.replace('ANY (ARRAY','ANY ARRAY'),'role',catalog(2),b3,()=>restoredPin));});

import {realpath,mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('INPUT resolves four actual paths without passing map indices to realpath',async()=>{
 const root=await mkdtemp(join(tmpdir(),'erp-runtime-input-'));
 try{
  const paths=['app','candidate','build','home'].map(n=>join(root,n));
  await Promise.all(paths.map(p=>mkdir(p)));
  await assert.rejects(Promise.all(paths.map(realpath)),{code:'ERR_INVALID_ARG_TYPE'});
  assert.deepEqual(await resolveInputPaths(paths),await Promise.all(paths.map(p=>realpath(p))));
  await assert.rejects(resolveInputPaths([...paths,join(root,'missing')]),{code:'ENOENT'});
 }finally{await rm(root,{recursive:true,force:true});}
});

test('slow scope checks run after fourth me body and binding before next request deadline',async()=>{
 const events=[],cookie='erp_session='+'a'.repeat(32),login='https://local/auth/login',me='https://local/auth/me',download='https://local/ordinary';
 let elapsed=0;
 const f=deferredScopeFetch({loginUrl:login,restrictedEmail:'restricted@example.invalid',restrictedId:'restricted-id',fetchImpl:async(u)=>{
  events.push(u);const started=elapsed;return {status:u===login?201:200,headers:{get:()=>cookie+'; Path=/'},async json(){assert.ok(elapsed-started<15000);events.push('body-consumed');return {};}};
 },checkScopes:async c=>{assert.equal(c,cookie);events.push('scope-checks');elapsed+=37139;}});
 await f.fetchImpl(login,{method:'POST',body:JSON.stringify({email:'restricted@example.invalid'})});
 const response=await f.fetchImpl(me,{method:'GET',headers:{Cookie:cookie}});
 await response.json();
 assert.equal(elapsed,0);
 await f.onIssuedSession({userId:'restricted-id'},async()=>{events.push('bound');});
 assert.equal(elapsed,37139);
 const document=await f.fetchImpl(download,{method:'GET'});await document.json();
 assert.deepEqual(events,[login,me,'body-consumed','bound','scope-checks',download,'body-consumed']);
});
test('scope denial or missing cookie fails closed at issued binding',async()=>{
 let calls=0,bound=0;const login='login',cookie='erp_session='+'a'.repeat(32),d={userId:'restricted-id'};
 const f=deferredScopeFetch({loginUrl:login,restrictedEmail:'restricted',restrictedId:'restricted-id',fetchImpl:async()=>{calls++;return {status:201,headers:{get:()=>cookie}};},checkScopes:async()=>{throw Error('SCOPE_STATUS');}});
 const bind=async()=>{bound++;};
 await f.onIssuedSession({userId:'other'},bind);
 await assert.rejects(f.onIssuedSession(d,bind),/RESTRICTED_COOKIE/);assert.equal(calls,0);
 await f.fetchImpl(login,{method:'POST',body:JSON.stringify({email:'restricted'})});
 await assert.rejects(f.onIssuedSession(d,bind),/SCOPE_STATUS/);assert.equal(calls,1);
 await assert.rejects(f.onIssuedSession(d,bind),/RESTRICTED_COOKIE/);assert.equal(calls,1);assert.equal(bound,4);
});
test('probe diagnostics expose only redacted M7 code tokens',()=>{
 assert.deepEqual(redactedProbeCodes({code:'M7_PERSISTED_EXPECTED_SESSIONS',httpCode:'M7_VERIFY_UNEXPECTED'}),{probeCode:'M7_PERSISTED_EXPECTED_SESSIONS',httpCode:'M7_VERIFY_UNEXPECTED'});
 assert.deepEqual(redactedProbeCodes({code:'private failure with token',httpCode:'M7_unsafe'}),{probeCode:null,httpCode:null});
});
