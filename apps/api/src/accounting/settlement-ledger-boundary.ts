import {createHash} from 'node:crypto';
import type {previewSyntheticSettlementDraft} from './settlement-draft-preview';
type Draft=ReturnType<typeof previewSyntheticSettlementDraft>;
type Rule={id:string;companyId:string;ruleCode:string;version:number;sourceType:string;evidenceReference:string;syntheticMapping:unknown};
type Account={id:string;companyId:string;code:string;accountType:string;isActive:boolean};
type Period={id:string;companyId:string;startDate:Date;endDate:Date;closedAt:Date|null};
const hold=():never=>{throw Error('SYNTHETIC_SETTLEMENT_LEDGER_BOUNDARY_HOLD');};
const day=(d:unknown):d is string=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&d>='0001-01-01'&&Number.isFinite(Date.parse(d+'T00:00:00Z'))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
const date=(d:Date)=>d instanceof Date&&Number.isFinite(d.getTime())&&d.toISOString().endsWith('T00:00:00.000Z')?d.toISOString().slice(0,10):hold();
/** Read-only fixture GL boundary. A selected posting date is a test input, not
 * a recognized accounting date. Never produces a postable command. */
export function reconcileSyntheticSettlementLedgerBoundary(draft:Draft,companyId:string,projectId:string,periodId:string,postingDate:string,period:Period,rule:Rule,accounts:readonly Account[]){
 if(process.env.NODE_ENV!=='test'||!day(postingDate)||!companyId||!projectId||!periodId||draft.state!=='SYNTHETIC_SETTLEMENT_DRAFT_ONLY'||draft.currencyCode!=='THB'||draft.postingAuthorized!==false||draft.journalPosted!==false||draft.bankSettlementVerified!==false||!/^[a-f0-9]{64}$/.test(draft.source.reviewPin))return hold();
 if(!period||period.id!==periodId||period.companyId!==companyId||period.closedAt!==null||!rule||rule.id!==draft.source.ruleRevisionId||rule.companyId!==companyId||rule.sourceType!=='SYNTHETIC_GENERAL'||rule.evidenceReference!=='DISPOSABLE_NATIVE_TEST_ONLY'||!/^SYNTHETIC(?:-[A-Z0-9-]+)?$/.test(rule.ruleCode)||!Number.isSafeInteger(rule.version)||rule.version<1)return hold();
 const start=date(period.startDate),end=date(period.endDate);
 if(start>end||postingDate<start||postingDate>end)return hold();
 if(draft.lines.length!==2||draft.totalDebit!==draft.totalCredit||!(/^(0|[1-9][0-9]{0,15})\.[0-9]{2}$/.test(draft.totalDebit))||draft.totalDebit==='0.00')return hold();
 const debit=draft.lines.find(l=>l.side==='DEBIT'),credit=draft.lines.find(l=>l.side==='CREDIT');
 if(!debit||!credit||debit.accountId===credit.accountId||draft.lines.some(l=>l.companyId!==companyId||l.projectId!==projectId||l.amount!==draft.totalDebit))return hold();
 const mapping=rule.syntheticMapping;
 if(!mapping||typeof mapping!=='object'||Array.isArray(mapping)||Object.keys(mapping).length!==2||!('debitAccountIds' in mapping)||!('creditAccountIds' in mapping)||!Array.isArray(mapping.debitAccountIds)||!Array.isArray(mapping.creditAccountIds)||mapping.debitAccountIds.length!==1||mapping.creditAccountIds.length!==1||mapping.debitAccountIds[0]!==debit.accountId||mapping.creditAccountIds[0]!==credit.accountId)return hold();
 if(accounts.length!==2||new Set(accounts.map(a=>a.id)).size!==2||accounts.some(a=>a.companyId!==companyId||a.isActive!==true||!/^SYN-[A-Z0-9-]+$/.test(a.code)||!['ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE'].includes(a.accountType))||!accounts.some(a=>a.id===debit.accountId)||!accounts.some(a=>a.id===credit.accountId))return hold();
 const ordered=accounts.slice().sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 const reviewPin=createHash('sha256').update(JSON.stringify(['SYNTHETIC_SETTLEMENT_LEDGER_BOUNDARY_V1',draft.source.reviewPin,companyId,projectId,periodId,postingDate,start,end,rule.id,rule.ruleCode,rule.version,debit.accountId,credit.accountId,ordered.map(a=>[a.id,a.code,a.accountType]),draft.totalDebit])).digest('hex');
 return {state:'SYNTHETIC_SETTLEMENT_LEDGER_BOUNDARY_ONLY' as const,sourceReviewPin:draft.source.reviewPin,reviewPin,periodId,fixturePostingDate:postingDate,ruleRevisionId:rule.id,sourcePaymentId:draft.source.paymentId,totalDebit:draft.totalDebit,totalCredit:draft.totalCredit,bankSettlementVerified:false as const,postingAuthorized:false as const,journalPosted:false as const};
}
