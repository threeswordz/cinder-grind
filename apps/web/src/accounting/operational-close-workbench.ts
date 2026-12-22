export type CloseScope=Readonly<{companyId:string;userId:string}>;
export type CloseCommand=Readonly<{companyId:string;periodId:string;expectedReviewPin:string|null}>;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const hold=():never=>{throw Error('OPERATIONAL_CLOSE_WORKBENCH_HOLD');};
const shape=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=1000;
const amount=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9]\d{0,19})\.\d{2}$/.test(v);
const satang=(v:string)=>BigInt(v.replace('.',''));
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
export const closePermissions=['accounting.operational.close.review','accounting.operational.handoff.view','projects.access_all','finance.payment.view','finance.ap.view','finance.ar.view'];
export function canReviewClose(permissions:readonly string[]){return closePermissions.every(p=>permissions.includes(p));}
export function pinCloseCommand(scope:CloseScope,periodId:string,expectedReviewPin:string|null):CloseCommand{
 if(![scope.companyId,scope.userId,periodId].every(uuid)||(expectedReviewPin!==null&&!hash(expectedReviewPin)))return hold();
 return Object.freeze({companyId:scope.companyId,periodId,expectedReviewPin});
}
const mandatory=['BANK_RECONCILIATION_UNVERIFIED','STATUTORY_ASSET_PAYROLL_REVIEW_UNAPPROVED','OPENING_BALANCES_UNVERIFIED','FINANCIAL_CLOSE_NOT_AUTHORIZED','INVOICE_POSTING_COMPLETENESS_UNVERIFIED'];
const countKeys=['projects','approvedPayments','postedPayments','unpostedPayments','unsupportedPayments','paymentJournals','invoiceJournals','otherJournals','unsealedJournals','unpostedDrafts','atomicBatches'] as const;
export function validateCloseReview(cmd:CloseCommand,raw:unknown){
 if(!shape(raw,['scope','basis','currencyCode','counts','paymentMovement','invoiceMovement','projectReviews','blockers','reviewPin','bankSettlementVerified','fullLedgerComplete','periodCloseAuthorized'])||
 raw.basis!=='PAYMENT_AND_CORROBORATED_INVOICE_MOVEMENTS_ONLY'||raw.currencyCode!=='THB'||raw.bankSettlementVerified!==false||raw.fullLedgerComplete!==false||raw.periodCloseAuthorized!==false||
 !hash(raw.reviewPin)||(cmd.expectedReviewPin!==null&&raw.reviewPin!==cmd.expectedReviewPin))return hold();
 const {scope,counts,paymentMovement:m,invoiceMovement:im,projectReviews,blockers}=raw;
 if(!shape(scope,['companyId','periodId','from','through','closedAt'])||scope.companyId!==cmd.companyId||scope.periodId!==cmd.periodId||!day(scope.from)||!day(scope.through)||scope.from>scope.through||
 (scope.closedAt!==null&&(typeof scope.closedAt!=='string'||!Number.isFinite(Date.parse(scope.closedAt))||new Date(scope.closedAt).toISOString()!==scope.closedAt)))return hold();
 if(!shape(counts,countKeys)||!countKeys.every(k=>count(counts[k])))return hold();
 const c=counts as Record<typeof countKeys[number],number>;
 if(c.approvedPayments!==c.postedPayments+c.unpostedPayments||c.unsupportedPayments>c.unpostedPayments||c.paymentJournals!==c.postedPayments||c.unsealedJournals>c.otherJournals||
  c.atomicBatches*2>c.postedPayments||c.projects>c.approvedPayments)return hold();
 if(!shape(m,['inbound','outbound','totalDebit','totalCredit'])||!amount(m.inbound)||!amount(m.outbound)||!amount(m.totalDebit)||!amount(m.totalCredit)||
 m.totalDebit!==m.totalCredit||satang(m.inbound)+satang(m.outbound)!==satang(m.totalDebit)||(c.postedPayments===0)!==(m.totalDebit==='0.00'))return hold();
 if(!shape(im,['postedAP','postedAR','ap','ar','totalDebit','totalCredit','sourceCompletenessVerified'])||!count(im.postedAP)||!count(im.postedAR)||
 im.postedAP+im.postedAR!==c.invoiceJournals||!amount(im.ap)||!amount(im.ar)||!amount(im.totalDebit)||!amount(im.totalCredit)||
 im.totalDebit!==im.totalCredit||satang(im.ap)+satang(im.ar)!==satang(im.totalDebit)||(im.postedAP===0)!==(im.ap==='0.00')||(im.postedAR===0)!==(im.ar==='0.00')||
 im.sourceCompletenessVerified!==false)return hold();
 if(!Array.isArray(projectReviews)||projectReviews.length!==c.projects)return hold();
 const ids=new Set<string>();let approved=0,posted=0,batches=0;
 const projects=projectReviews.map(p=>{
  if(!shape(p,['projectId','snapshotPin','approvedPayments','postedPayments','atomicBatches'])||!uuid(p.projectId)||ids.has(p.projectId)||!hash(p.snapshotPin)||
   !count(p.approvedPayments)||!count(p.postedPayments)||!count(p.atomicBatches)||p.postedPayments>p.approvedPayments||p.atomicBatches*2>p.postedPayments)return hold();
  ids.add(p.projectId);approved+=p.approvedPayments;posted+=p.postedPayments;batches+=p.atomicBatches;
  return {projectId:p.projectId,snapshotPin:p.snapshotPin,approvedPayments:p.approvedPayments,postedPayments:p.postedPayments,atomicBatches:p.atomicBatches};
 });
 if(approved!==c.approvedPayments||posted!==c.postedPayments||batches!==c.atomicBatches)return hold();
 const expected=[...mandatory];
 if(c.unpostedPayments)expected.push('PAYMENT_POSTING_GAPS');if(c.otherJournals)expected.push('OTHER_JOURNAL_SOURCES_NOT_ADMITTED');
 if(c.unsealedJournals)expected.push('UNSEALED_JOURNALS');if(c.unpostedDrafts)expected.push('UNPOSTED_DRAFTS');
 if(!Array.isArray(blockers)||blockers.length!==expected.length||expected.some(b=>!blockers.includes(b)))return hold();
 return {scope:{companyId:cmd.companyId,periodId:cmd.periodId,from:scope.from,through:scope.through,closedAt:scope.closedAt as string|null},
 counts:{...c},paymentMovement:{inbound:m.inbound,outbound:m.outbound,totalDebit:m.totalDebit,totalCredit:m.totalCredit},invoiceMovement:{postedAP:im.postedAP,postedAR:im.postedAR,ap:im.ap,ar:im.ar,totalDebit:im.totalDebit,totalCredit:im.totalCredit,sourceCompletenessVerified:false as const},projectReviews:projects,blockers:expected,reviewPin:raw.reviewPin};
}
export type CloseReview=ReturnType<typeof validateCloseReview>;
type Request=(path:string,init:RequestInit)=>Promise<unknown>;
export function createOperationalClosePort(request:Request,scope:CloseScope){
 const identity=Object.freeze({...scope});
 return async(s:CloseScope,cmd:CloseCommand)=>{
  if(s.companyId!==identity.companyId||s.userId!==identity.userId||cmd.companyId!==identity.companyId)return hold();
  const body=pinCloseCommand(identity,cmd.periodId,cmd.expectedReviewPin);
  const r=await request('/accounting/operational/close/review',{method:'POST',cache:'no-store',body:JSON.stringify(body)});
  if(!shape(r,['data']))return hold();return validateCloseReview(body,r.data);
 };
}
