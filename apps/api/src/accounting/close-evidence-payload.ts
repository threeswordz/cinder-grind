// Bind synthetic close observations to immutable draft identities and exact sealed movements.
// The fingerprint is comparison evidence, never authorization to lock or close.
type Scope={companyId:string;periodId:string;ruleRevisionId:string;startDate:Date;endDate:Date;closedAt:Date|null};
type Draft={id:string;companyId:string;periodId:string;ruleRevisionId:string;sourceEventKey:string;version:number;postingDate:Date};
type Journal={id:string;companyId:string;periodId:string;ruleRevisionId:string;sourceEventKey:string;sealedAt:Date|null;draftRevisionId:string|null;postingDate:Date;reversesJournalId:string|null};
type Line={id:string;companyId:string;journalId:string;lineNo:number;accountId:string;projectId:string|null;side:string;amountSatang:bigint};
const fail=():never=>{throw Error('GL_CLOSE_SNAPSHOT_INVALID');};
const date=(v:Date)=>{if(!(v instanceof Date)||!Number.isFinite(v.getTime()))return fail();return v.toISOString();};
const optionalDate=(v:Date|null)=>v===null?null:date(v);
const order=(a:string,b:string)=>a<b?-1:a>b?1:0;
export function closeEvidencePayload(scope:Scope,drafts:readonly Draft[],journals:readonly Journal[],sealedLines:readonly Line[]){
 if(!scope.companyId||!scope.periodId||!scope.ruleRevisionId||drafts.length>1000||journals.length>1000||sealedLines.length>1000000||date(scope.startDate)>date(scope.endDate))return fail();
 const draftIds=new Set<string>(),journalIds=new Set<string>(),lineIds=new Set<string>(),linePositions=new Set<string>(),sealed=new Set<string>();
 const d=[...drafts].sort((a,b)=>order(a.id,b.id)).map(r=>{if(!r.id||draftIds.has(r.id)||r.companyId!==scope.companyId||r.ruleRevisionId!==scope.ruleRevisionId||!r.periodId||!r.sourceEventKey||!Number.isSafeInteger(r.version)||r.version<1)return fail();draftIds.add(r.id);return [r.id,r.periodId,r.sourceEventKey,r.version,date(r.postingDate)];});
 const j=[...journals].sort((a,b)=>order(a.id,b.id)).map(r=>{if(!r.id||journalIds.has(r.id)||r.companyId!==scope.companyId||r.periodId!==scope.periodId||r.ruleRevisionId!==scope.ruleRevisionId||!r.sourceEventKey||(r.draftRevisionId!==null&&!draftIds.has(r.draftRevisionId)))return fail();journalIds.add(r.id);if(r.sealedAt!==null)sealed.add(r.id);return [r.id,r.sourceEventKey,optionalDate(r.sealedAt),r.draftRevisionId,date(r.postingDate),r.reversesJournalId];});
 const totals=new Map<string,{debit:bigint;credit:bigint;count:number}>();
 const l=[...sealedLines].sort((a,b)=>order(a.journalId,b.journalId)||a.lineNo-b.lineNo).map(r=>{
  const pos=JSON.stringify([r.journalId,r.lineNo]);
  if(!r.id||lineIds.has(r.id)||linePositions.has(pos)||r.companyId!==scope.companyId||!sealed.has(r.journalId)||!r.accountId||!Number.isSafeInteger(r.lineNo)||r.lineNo<1||!['DEBIT','CREDIT'].includes(r.side)||typeof r.amountSatang!=='bigint'||r.amountSatang<=0n)return fail();
  lineIds.add(r.id);linePositions.add(pos);const t=totals.get(r.journalId)??{debit:0n,credit:0n,count:0};t.count++;if(r.side==='DEBIT')t.debit+=r.amountSatang;else t.credit+=r.amountSatang;totals.set(r.journalId,t);
  return [r.id,r.journalId,r.lineNo,r.accountId,r.projectId,r.side,r.amountSatang.toString()];
 });
 for(const id of sealed){const t=totals.get(id);if(!t||t.count<2||t.count>1000||t.debit!==t.credit)return fail();}
 return JSON.stringify(['SYNTHETIC_CLOSE_OBSERVATION_V1',scope.companyId,scope.periodId,scope.ruleRevisionId,date(scope.startDate),date(scope.endDate),optionalDate(scope.closedAt),d,j,l]);
}
