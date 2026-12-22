import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){
 if(context.parentURL?.endsWith('/operational-invoice-close.ts')&&['./operational-gl-policy','./ledger-contract'].includes(specifier))return next(specifier+'.ts',context);
 return next(specifier,context);
}});
const {reconcileInvoiceClose}=await import('./operational-invoice-close.ts');hook.deregister();
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const scope={companyId:id(1),periodId:id(2),from:'2026-03-01',through:'2026-03-31'},pid=id(3),rid=id(4),uid=id(5),iid=id(6),jid=id(7);
const sourceType='OPERATIONAL_INVOICE_ACCRUAL',digest='a'.repeat(64),date=new Date('2026-03-05');
const j={id:jid,companyId:scope.companyId,periodId:scope.periodId,ruleRevisionId:rid,sourceType,sourceEventKey:'OPERATIONAL_INVOICE:AP:'+iid,actorUserId:uid,postingDate:date,currencyCode:'THB',sealedAt:date,draftRevisionId:null,reversesJournalId:null,
 lines:['DEBIT','CREDIT'].map((side,i)=>({id:id(i+8),companyId:scope.companyId,journalId:jid,lineNo:i+1,accountId:id(i+10),projectId:pid,side,amountSatang:9007199254740993n}))};
const receipt={sourceEventKey:j.sourceEventKey,invoiceId:iid,kind:'AP',projectId:pid,ruleRevisionId:rid,ruleDigest:digest,sourcePin:'b'.repeat(64),periodId:scope.periodId,postingDate:'2026-03-05',amountSatang:'9007199254740993',taxPolicyReference:'Approved mapping reference',accountingEvidenceReference:'Explicit accounting evidence',taxDisposition:'GROSS_ONLY_NO_SEPARATE_TAX_LINES',validatedByUserId:uid};
const a={id:id(12),companyId:scope.companyId,entityType:'GL_OPERATIONAL_INVOICE',entityId:jid,action:'VALIDATE_AND_POST',actorUserId:uid,newValues:receipt,occurredAt:date};
const r={id:rid,companyId:scope.companyId,sourceType,evidenceReference:'ACC_D01_INVOICE_RULE_V1:'+digest,syntheticMapping:null};
test('sealed invoice journal matches exact protected receipt, rule and satang movement',()=>{
 const [m]=reconcileInvoiceClose(scope,[j],[a],[r]);
 assert.equal(m.amount,'90071992547409.93');assert.equal(m.kind,'AP');
 assert.notEqual(m.evidencePin,reconcileInvoiceClose(scope,[j],[{...a,newValues:{...receipt,accountingEvidenceReference:'Different evidence'}}],[r])[0].evidencePin);
});
test('denies missing, duplicate, wrong source, wrong tax treatment, amount, scope and reversal evidence',()=>{
 for(const [js,as,rs] of [[[j],[],[r]],[[j],[a,a],[r]],[[j],[a],[{...r,evidenceReference:'wrong'}]],[[{...j,sealedAt:null}],[a],[r]],[[{...j,reversesJournalId:id(99)}],[a],[r]],
 [[j],[{...a,newValues:{...receipt,amountSatang:'9007199254740992'}}],[r]],[[j],[{...a,newValues:{...receipt,taxDisposition:'UNKNOWN'}}],[r]],[[j],[{...a,newValues:{...receipt,projectId:id(99)}}],[r]],
 [[j],[{...a,actorUserId:id(99)}],[r]]])assert.throws(()=>reconcileInvoiceClose(scope,js,as,rs),/HOLD/);
});

test('one independently approved rule revision is reusable for multiple exact invoice receipts',()=>{
 const second={...j,id:id(20),sourceEventKey:'OPERATIONAL_INVOICE:AP:'+id(21),lines:j.lines.map((l,i)=>({...l,id:id(30+i),journalId:id(20)}))};
 const secondAudit={...a,id:id(22),entityId:second.id,newValues:{...receipt,invoiceId:id(21),sourceEventKey:second.sourceEventKey}};
 const rows=reconcileInvoiceClose(scope,[j,second],[a,secondAudit],[r]);assert.equal(rows.length,2);assert.ok(rows.every(m=>m.periodId===scope.periodId));
 assert.throws(()=>reconcileInvoiceClose(scope,[j,second],[a,secondAudit],[r,r]),/HOLD/);
});
