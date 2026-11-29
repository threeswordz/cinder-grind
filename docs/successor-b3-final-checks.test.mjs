import test from 'node:test';
import assert from 'node:assert/strict';
import {names} from './successor-b3-schema-proof.mjs';
import {checkPair,verifyPairs,verifySchema,sourcePin,restoredPin} from './successor-b3-final-checks.mjs';
const fixtureTables=['gl_accounts','gl_journal_lines','hr_actual_overtime_evidence','hr_attendance_revisions','hr_work_request_days','hr_work_request_revisions','hr_work_requests'];
// Exact seven captured pg_dump pairs, from the Owner's #479 receipt; catalog strings remove only DDL prefix/trailing comma.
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
const fixtures=()=>observed.map(([name,s,r,comma],i)=>{
 const meta={name,table:fixtureTables[i],type:'c',validated:true,local:true,inherited:0,noinherit:false};
 return {pair:{name,source:'    CONSTRAINT '+name+' '+s+comma,restored:'    CONSTRAINT '+name+' '+r+comma},a:{...meta,definition:s},b:{...meta,definition:r}};
});
for(const f of fixtures())test('positive '+f.pair.name,()=>checkPair(f.pair.name,f.a.definition,f.b.definition));
for(const change of [s=>s.replace("'LIABILITY'","'UNAPPROVED'"),s=>s.replace(", ('LIABILITY'::character varying)::text",""),s=>s.replace("('LIABILITY'::character varying)::text","('LIABILITY'::character varying)::text, ('UNAPPROVED'::character varying)::text"),s=>s.replace('= ANY','<> ALL'),s=>s.replace('CHECK (','CHECK ((x IS NULL) OR '),s=>s.replace('ARRAY[','ARRAY[ '),s=>s.replace("('ASSET'::character varying)::text, ('LIABILITY'::character varying)::text","('LIABILITY'::character varying)::text, ('ASSET'::character varying)::text")])test('rejects changed array semantics/variant',()=>{const f=fixtures()[0];assert.throws(()=>checkPair(f.pair.name,f.a.definition,change(f.b.definition)));});
for(const change of [s=>s.replace('1440','1441'),s=>s.replace('>= 0','> 0'),s=>s.replace(' AND ',' OR '),s=>s.replace('actual_minutes >= 0','actual_minutes IS NULL'),s=>s.replace('(actual_minutes >= 0)','((actual_minutes >= 0))')])test('rejects overtime changes',()=>{const f=fixtures()[2];assert.throws(()=>checkPair(f.pair.name,f.a.definition,change(f.b.definition)));});
test('requires all catalog definitions and metadata',()=>{const f=fixtures(),p=f.map(x=>x.pair),a=f.map(x=>x.a),b=f.map(x=>x.b);assert.equal(verifyPairs(p,a,b),true);assert.throws(()=>verifyPairs(p,a,b.slice(1)));assert.throws(()=>verifyPairs(p,a,b.map((x,i)=>i===0?{...x,validated:false}:x)));assert.throws(()=>verifyPairs(p,a,b.map((x,i)=>i===0?{...x,definition:x.definition+' '}:x)));});
test('rejects unrelated DDL, changed source or restored, missing/extra lines',()=>{const f=fixtures(),a=f.map(x=>x.a),b=f.map(x=>x.b),s=f.map(x=>x.pair.source).join('\n'),r=f.map(x=>x.pair.restored).join('\n'),digest=x=>x===s?sourcePin:x===r?restoredPin:'different';assert.equal(verifySchema(s,r,'a','b',a,b,digest).schema,sourcePin);for(const bad of [r+'\nCREATE TABLE extra();',r+'\n'+f[0].pair.restored,r.split('\n').slice(1).join('\n')])assert.throws(()=>verifySchema(s,bad,'a','b',a,b,digest));assert.throws(()=>verifySchema(s+' ',r,'a','b',a,b,digest));});

test('rejects historical malformed ANY wrapper',()=>{const f=fixtures()[0];const bad=f.b.definition.replace('ANY (ARRAY[','ANY ARRAY[').replace('::text])))','::text]))');assert.notEqual(bad,f.b.definition);assert.throws(()=>checkPair(f.pair.name,f.a.definition,bad),/ARRAY_VARIANT/);});
test('rejects ALL null-guard drift and missing cast wrapper',()=>{const f=fixtures()[3];for(const bad of [f.b.definition.replace('reason IS NOT NULL','reason IS NULL'),f.b.definition.replace('<> ALL (ARRAY[','<> ALL ARRAY[')]){assert.notEqual(bad,f.b.definition);assert.throws(()=>checkPair(f.pair.name,f.a.definition,bad));}});
test('exact captured eight array expressions and seven ordered CHECK names',()=>{assert.deepEqual(observed.map(x=>x[0]),names);assert.equal(observed.reduce((n,x)=>n+(x[1].match(/ARRAY\[/g)||[]).length,0),8);});
