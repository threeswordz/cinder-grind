import test from 'node:test';
import assert from 'node:assert/strict';
import {names} from './successor-b3-schema-proof.mjs';
import {checkPair,verifyPairs,verifySchema,sourcePin,restoredPin} from './successor-b3-final-checks.mjs';
const fixtureTables=['gl_accounts','gl_journal_lines','hr_actual_overtime_evidence','hr_attendance_revisions','hr_work_request_days','hr_work_request_revisions','hr_work_requests'];
const ar="((ARRAY['A'::character varying, 'B'::character varying])::text[])";
const br="ARRAY[('A'::character varying)::text, ('B'::character varying)::text]";
const atom=(x,y)=>'((x)::text '+y+' ('+x+'))';
const fixtures=()=>names.map((name,i)=>{
 const s=i===2?'CHECK ((((requested >= 1) AND (requested <= 1440)) AND (actual >= 0) AND (actual <= 1440)))':i===3?'CHECK (('+[atom(ar,'= ANY'),atom(ar,'= ANY'),atom(ar,'<> ALL')].join(' AND ')+'))':'CHECK ('+atom(ar,'= ANY')+')';
 const r=i===2?'CHECK (((requested >= 1) AND (requested <= 1440) AND (actual >= 0) AND (actual <= 1440)))':s.replaceAll(ar,br);
 const meta={name,table:fixtureTables[i],type:'c',validated:true,local:true,inherited:0,noinherit:false};
 return {pair:{name,source:'    CONSTRAINT '+name+' '+s,restored:'    CONSTRAINT '+name+' '+r},a:{...meta,definition:s},b:{...meta,definition:r}};
});
for(const f of fixtures())test('positive '+f.pair.name,()=>checkPair(f.pair.name,f.a.definition,f.b.definition));
for(const change of [s=>s.replace("'B'","'C'"),s=>s.replace(", ('B'::character varying)::text",""),s=>s.replace("('B'::character varying)::text","('B'::character varying)::text, ('C'::character varying)::text"),s=>s.replace('= ANY','<> ALL'),s=>s.replace('CHECK (','CHECK ((x IS NULL) OR '),s=>s.replace('ARRAY[','ARRAY[ '),s=>s.replace("('A'::character varying)::text, ('B'::character varying)::text","('B'::character varying)::text, ('A'::character varying)::text")])test('rejects changed array semantics/variant',()=>{const f=fixtures()[0];assert.throws(()=>checkPair(f.pair.name,f.a.definition,change(f.b.definition)));});
for(const change of [s=>s.replace('1440','1441'),s=>s.replace('>= 0','> 0'),s=>s.replace(' AND ',' OR '),s=>s.replace('actual >= 0','actual IS NULL'),s=>s.replace('(actual >= 0)','((actual >= 0))')])test('rejects overtime changes',()=>{const f=fixtures()[2];assert.throws(()=>checkPair(f.pair.name,f.a.definition,change(f.b.definition)));});
test('requires all catalog definitions and metadata',()=>{const f=fixtures(),p=f.map(x=>x.pair),a=f.map(x=>x.a),b=f.map(x=>x.b);assert.equal(verifyPairs(p,a,b),true);assert.throws(()=>verifyPairs(p,a,b.slice(1)));assert.throws(()=>verifyPairs(p,a,b.map((x,i)=>i===0?{...x,validated:false}:x)));assert.throws(()=>verifyPairs(p,a,b.map((x,i)=>i===0?{...x,definition:x.definition+' '}:x)));});
test('rejects unrelated DDL, changed source or restored, missing/extra lines',()=>{const f=fixtures(),a=f.map(x=>x.a),b=f.map(x=>x.b),s=f.map(x=>x.pair.source).join('\n'),r=f.map(x=>x.pair.restored).join('\n'),digest=x=>x===s?sourcePin:x===r?restoredPin:'different';assert.equal(verifySchema(s,r,'a','b',a,b,digest).schema,sourcePin);for(const bad of [r+'\nCREATE TABLE extra();',r+'\n'+f[0].pair.restored,r.split('\n').slice(1).join('\n')])assert.throws(()=>verifySchema(s,bad,'a','b',a,b,digest));assert.throws(()=>verifySchema(s+' ',r,'a','b',a,b,digest));});
