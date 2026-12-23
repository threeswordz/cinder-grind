import {createHash} from 'node:crypto';
import {postingDate,postingUuid} from './operational-gl-policy';
import {satangText,thbSatang} from './ledger-contract';
import type {reconcileRecordedOpening} from './operational-opening-reconciliation';
type Review=ReturnType<typeof reconcileRecordedOpening>;
export type CoverageSource=Readonly<{id:string;companyId:string;projectId:string;date:string;direction:string;amount:string;currency:string;approvedAt:string;approvedBy:string;createdBy:string}>;
const hold=():never=>{throw Error('OPERATIONAL_CLOSE_REVIEW_HOLD');};
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** All approved payment events through the selected period end, independently
 * partitioned into recorded GL windows or uncovered dates. Coverage is not
 * recognition, proof of bank settlement or authority to create a GL period. */
export function attachPaymentPeriodCoverage(review:Review,sources:readonly CoverageSource[],expected:ReadonlyMap<string,readonly string[]>){
 const {scope}=review,windows=[...review.openingReconciliation.periods.map(p=>({periodId:p.periodId,from:p.from,through:p.through})),{periodId:scope.periodId,from:scope.from,through:scope.through}];
 if(sources.length>25000||expected.size!==windows.length)return hold();
 const remaining=new Map<string,Set<string>>();
 for(const w of windows){const ids=expected.get(w.periodId);if(!ids||ids.length>1000||new Set(ids).size!==ids.length)return hold();remaining.set(w.periodId,new Set(ids));}
 const seen=new Set<string>(),rows=[];let inbound=0n,outbound=0n;
 const ordered=[...sources].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 for(const p of ordered){
  if(!postingUuid(p.id)||seen.has(p.id)||p.companyId!==scope.companyId||!postingUuid(p.projectId)||!postingDate(p.date)||p.date>scope.through||
   !['INBOUND','OUTBOUND'].includes(p.direction)||p.currency!=='THB'||!postingUuid(p.approvedBy)||!postingUuid(p.createdBy)||p.approvedBy===p.createdBy||
   !Number.isFinite(Date.parse(p.approvedAt))||new Date(p.approvedAt).toISOString()!==p.approvedAt)return hold();
  seen.add(p.id);const value=thbSatang(p.amount),assigned=windows.filter(w=>p.date>=w.from&&p.date<=w.through);
  if(assigned.length>1)return hold();
  if(assigned.length){if(!remaining.get(assigned[0]!.periodId)?.delete(p.id))return hold();continue;}
  if(p.direction==='INBOUND')inbound+=value;else outbound+=value;
  rows.push({paymentId:p.id,projectId:p.projectId,date:p.date,direction:p.direction,amount:satangText(value)});
 }
 if([...remaining.values()].some(x=>x.size)||rows.length>1000)return hold();
 const periodCounts=windows.map(w=>({periodId:w.periodId,approvedCount:expected.get(w.periodId)!.length}));
 const coveredCount=periodCounts.reduce((n,p)=>n+p.approvedCount,0);
 if(coveredCount+rows.length!==sources.length||periodCounts.at(-1)?.approvedCount!==review.counts.approvedPayments)return hold();
 const facts={basis:'APPROVED_PAYMENT_DATE_PERIOD_COVERAGE' as const,through:scope.through,coveredCount,approvedCount:sources.length,unassignedCount:rows.length,
  unassignedInbound:satangText(inbound),unassignedOutbound:satangText(outbound),periodCounts,rows,fullLedgerComplete:false as const,periodAssignmentAuthorized:false as const};
 const coveragePin=digest(['ACC08_PAYMENT_PERIOD_COVERAGE_V1',scope,ordered,windows,facts]);
 const blockers=rows.length?[...review.blockers,'PAYMENT_DATES_OUTSIDE_RECORDED_PERIODS']:review.blockers;
 return {...review,paymentCoverage:{...facts,coveragePin},blockers,reviewPin:digest(['ACC08_CLOSE_WITH_PAYMENT_COVERAGE_V1',review.reviewPin,coveragePin,blockers])};
}
