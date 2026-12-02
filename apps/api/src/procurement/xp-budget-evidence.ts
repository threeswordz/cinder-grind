// Internal evidence evaluator for BEN03 / PM03. The caller must resolve
// canonical scope, approved revision, policy basis, mapping and consumption
// in the same fenced transaction. Never expose this as a write/HTTP authority.
type Scope = Readonly<{companyId:string;projectId:string}>;
type MoneyBasis = Readonly<{basisId:string;currencyCode:string}>;
type Amount = Readonly<{amountMinor:bigint}>;
const nonblank = (v:string) => typeof v==='string' && v.length>0 && v.trim()===v;
const money = (v:bigint) => typeof v==='bigint' && v>=0n;
const key = (...parts:string[]) => JSON.stringify(parts);
const time = (v:Date) => v instanceof Date && Number.isFinite(v.getTime());
const scoped = (v:Scope,s:Scope) => v.companyId===s.companyId && v.projectId===s.projectId;
const sameBasis = (v:MoneyBasis,b:MoneyBasis) => v.basisId===b.basisId && v.currencyCode===b.currencyCode;
const validBasis = (b:MoneyBasis) => nonblank(b.basisId) && /^[A-Z]{3}$/.test(b.currencyCode);
const validScope = (s:Scope) => nonblank(s.companyId) && nonblank(s.projectId);
const refs = (v:readonly string[]) => Array.isArray(v) && v.length>0 && v.every(nonblank) && new Set(v).size===v.length;
const HOLD = 'HOLD_INVALID_EVIDENCE' as const;

export type BudgetDemand = Scope & MoneyBasis & Amount & Readonly<{sourceId:string;mappedBucketIds:readonly string[]}>;
export type BudgetBucket = Scope & MoneyBasis & Readonly<{
  revisionId:string;kind:'PROJECT'|'MAPPED';bucketId:string;approvedMinor:bigint;consumedMinor:bigint;
}>;
export type BudgetEvidence = MoneyBasis & Readonly<{
  companyId:string;revisions:readonly {projectId:string;revisionId:string}[];
  demands:readonly BudgetDemand[];buckets:readonly BudgetBucket[];
}>;

// This checks BOTH Project and every supplied mapped BOQ/category/item bucket.
// It does not define the unresolved tax/freight basis, allocation mapping,
// revision substitution or reservation semantics, or certify their completeness.
export function evaluateXpBudgetEvidence(input:BudgetEvidence) {
  if(!nonblank(input.companyId)||!validBasis(input)||!input.demands.length||!input.revisions.length)return HOLD;
  const revisions=new Map<string,string>();
  for(const r of input.revisions){
    if(!nonblank(r.projectId)||!nonblank(r.revisionId)||revisions.has(r.projectId))return HOLD;
    revisions.set(r.projectId,r.revisionId);
  }
  const sources=new Set<string>(), projects=new Set<string>(), required=new Map<string,bigint>();
  const add=(k:string,v:bigint)=>required.set(k,(required.get(k)??0n)+v);
  for(const d of input.demands){
    if(!validScope(d)||d.companyId!==input.companyId||!sameBasis(d,input)||!revisions.has(d.projectId)||
      !nonblank(d.sourceId)||sources.has(d.sourceId)||!money(d.amountMinor)||!refs(d.mappedBucketIds))return HOLD;
    sources.add(d.sourceId);projects.add(d.projectId);
    add(key(d.projectId,'PROJECT',d.projectId),d.amountMinor);
    for(const id of d.mappedBucketIds)add(key(d.projectId,'MAPPED',id),d.amountMinor);
  }
  if(projects.size!==revisions.size)return HOLD;
  const seen=new Set<string>();let exceeded=false;
  for(const b of input.buckets){
    const k=key(b.projectId,b.kind,b.bucketId), proposed=required.get(k);
    if(!validScope(b)||b.companyId!==input.companyId||!sameBasis(b,input)||!nonblank(b.bucketId)||
      !revisions.has(b.projectId)||revisions.get(b.projectId)!==b.revisionId||seen.has(k)||proposed===undefined||
      !money(b.approvedMinor)||!money(b.consumedMinor))return HOLD;
    seen.add(k);if(b.consumedMinor+proposed>b.approvedMinor)exceeded=true;
  }
  if(seen.size!==required.size)return HOLD;
  return exceeded?'OVER_SUPPLIED_LIMITS':'WITHIN_SUPPLIED_LIMITS';
}

type Event = Scope & Readonly<{eventId:string;actorUserId:string;at:Date}>;
const event = (v:Event,s:Scope,actor:string) => scoped(v,s)&&nonblank(v.eventId)&&nonblank(actor)&&v.actorUserId===actor&&time(v.at);
export type BudgetChangeEvent = Event & Readonly<{revisionId:string}>;
export type BudgetChangeEvidence = Scope & Readonly<{
  revisionId:string;commitmentAt:Date;khaimookUserId:string;benUserId:string;nancyUserId:string;
  reason:BudgetChangeEvent & {reason:string};proposal:BudgetChangeEvent;
  approval:BudgetChangeEvent & {approvalState:string};
}>;

// PM03: Khaimook reason -> Ben proposal -> Nancy approval before buying excess.
// Identity inputs must come from the authoritative configuration, never HTTP.
export function evaluateXpBudgetChangeEvidence(input:BudgetChangeEvidence) {
  const {reason,proposal,approval,revisionId,commitmentAt,khaimookUserId,benUserId,nancyUserId}=input;
  if(!validScope(input)||!nonblank(revisionId)||!time(commitmentAt)||
    !refs([khaimookUserId,benUserId,nancyUserId])||!reason.reason.trim()||
    !event(reason,input,khaimookUserId)||!event(proposal,input,benUserId)||!event(approval,input,nancyUserId)||
    !refs([reason.eventId,proposal.eventId,approval.eventId])||
    [reason,proposal,approval].some(e=>e.revisionId!==revisionId)||approval.approvalState!=='APPROVED'||
    !(reason.at<proposal.at&&proposal.at<approval.at&&approval.at<commitmentAt))return HOLD;
  return 'REVIEW_CHAIN_PRESENT' as const;
}

export type IncidentEvent = Event & Readonly<{incidentId:string}>;
export type EmergencyEvidence = Scope & MoneyBasis & Readonly<{
  incidentId:string;category:'SAFETY'|'PROPERTY_PROTECTION'|'SITE_STOPPAGE';reason:string;evidenceIds:readonly string[];
  benUserId:string;nancyUserId:string;
  authorization:IncidentEvent & MoneyBasis & {limitMinor:bigint};
  expenses:readonly (Scope & MoneyBasis & Amount & {incidentId:string;expenseId:string;at:Date;evidenceIds:readonly string[]})[];
  benReview:IncidentEvent|null;nancyReview:IncidentEvent|null;
}>;

// BEN02.2: incident-specific Ben limit before expenditure. Exact cumulative
// spending uses the supplied canonical money basis. Missing review remains
// pending; retrospective review does not cure an exceeded or missing limit.
export function evaluateXpEmergencyEvidence(input:EmergencyEvidence) {
  const {authorization:a,benReview,nancyReview,benUserId,nancyUserId,incidentId}=input;
  if(!validScope(input)||!validBasis(input)||!nonblank(incidentId)||!refs([benUserId,nancyUserId])||
    !['SAFETY','PROPERTY_PROTECTION','SITE_STOPPAGE'].includes(input.category)||!input.reason.trim()||!refs(input.evidenceIds)||
    !event(a,input,benUserId)||a.incidentId!==incidentId||!sameBasis(a,input)||!money(a.limitMinor))return HOLD;
  const expenses=new Set<string>();let total=0n, latest=a.at;
  for(const e of input.expenses){
    if(!scoped(e,input)||e.incidentId!==incidentId||!sameBasis(e,input)||!nonblank(e.expenseId)||expenses.has(e.expenseId)||
      !money(e.amountMinor)||e.amountMinor===0n||!time(e.at)||!(a.at<e.at)||!refs(e.evidenceIds))return HOLD;
    expenses.add(e.expenseId);total+=e.amountMinor;if(e.at>latest)latest=e.at;
  }
  if(total>a.limitMinor)return 'OVER_INCIDENT_LIMIT' as const;
  if(!expenses.size)return benReview||nancyReview?HOLD:'NO_EXPENDITURE' as const;
  if(!benReview)return nancyReview?HOLD:'BEN_REVIEW_PENDING' as const;
  if(!event(benReview,input,benUserId)||benReview.incidentId!==incidentId||benReview.eventId===a.eventId||!(latest<benReview.at))return HOLD;
  if(!nancyReview)return 'NANCY_REVIEW_PENDING' as const;
  if(!event(nancyReview,input,nancyUserId)||nancyReview.incidentId!==incidentId||
    !refs([a.eventId,benReview.eventId,nancyReview.eventId])||!(benReview.at<nancyReview.at))return HOLD;
  return 'REVIEW_CHAIN_PRESENT' as const;
}
