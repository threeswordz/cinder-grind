import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){
 if(context.parentURL?.endsWith('/operational-invoice-census.ts')&&['./operational-gl-policy','./ledger-contract'].includes(specifier))return next(specifier+'.ts',context);
 return next(specifier,context);
}});
const {buildInvoiceCensus:build}=await import('./operational-invoice-census.ts');hook.deregister();
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const cid=id(1),period=id(2),project=id(3),other=id(4);
const candidate=(n,kind='AP',state=kind==='AP'?'APPROVED':'ISSUED')=>({companyId:cid,projectId:project,invoiceId:id(n),kind,state,currencyCode:'THB',invoiceDate:'2026-01-02',updatedAt:'2026-01-03T00:00:00.000Z',amount:'90071992547409.93'});
const member=(c,n,p=period)=>({journalId:id(n),periodId:p,projectId:c.projectId,invoiceId:c.invoiceId,kind:c.kind,amount:c.amount,evidencePin:'a'.repeat(64)});
const a=candidate(10),b=candidate(11,'AR'),c=candidate(12,'AR','APPROVED'),d=candidate(13),e=candidate(14,'AR');
const ja=member(a,20),jb=member(b,21,other);
test('complete current-header census distinguishes selected and elsewhere, unposted candidates and legacy AR',()=>{
 const r=build(cid,period,[e,c,d,b,a],[jb,ja]);assert.deepEqual(r.counts,{approvedAP:2,issuedAR:2,legacyAR:1,postedSelected:1,postedOther:1,unpostedAP:1,unpostedIssuedAR:1});
 assert.deepEqual(r.rows.map(r=>r.status),['POSTED_SELECTED_PERIOD','UNPOSTED_CANDIDATE','POSTED_OTHER_PERIOD','LEGACY_AR_HELD','UNPOSTED_CANDIDATE']);
 assert.equal(r.rows[0].gross,'90071992547409.93');assert.equal(r.candidateCensusComplete,true);assert.equal(r.unpostedRecognitionPeriodVerified,false);
 assert.equal(r.censusPin,build(cid,period,[a,b,c,d,e],[ja,jb]).censusPin);
 assert.notEqual(r.censusPin,build(cid,period,[a,b,c,e],[ja,jb]).censusPin);
 assert.notEqual(r.censusPin,build(cid,period,[a,b,{...c,updatedAt:'2026-01-04T00:00:00.000Z'},d,e],[ja,jb]).censusPin);
});
test('hold orphan journal, duplicate source/journal, legacy posting or mismatched project/amount',()=>{
 for(const [cs,js] of [[[a],[jb]],[[a,a],[ja]],[[a],[ja,ja]],[[c],[member(c,22)]],[[a],[{...ja,projectId:other}]],[[a],[{...ja,amount:'1.00'}]],[[{...a,companyId:other}],[ja]],[[{...a,state:'SUBMITTED'}],[]],[[{...a,currencyCode:'USD'}],[]]])assert.throws(()=>build(cid,period,cs,js),/HOLD/);
});
test('overflow is not partial evidence and empty census does not authorize close',()=>{
 assert.throws(()=>build(cid,period,Array.from({length:1001},(_,i)=>candidate(100+i)),[]),/HOLD/);
 const r=build(cid,period,[],[]);assert.equal(r.rows.length,0);assert.equal(r.unpostedRecognitionPeriodVerified,false);
});
