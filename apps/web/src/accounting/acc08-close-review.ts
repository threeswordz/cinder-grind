// UI admission for the existing optional reviewed synthetic lock. This does not
// make any observation an authorization to close a real financial period.
type Read<T>={isSuccess:boolean;isFetching:boolean;isPaused:boolean;dataUpdatedAt:number;data?:T|undefined};
type Period={id:string;companyId:string;closedAt:string|null};
type Balance={periodId:string;locked:boolean;journalCount:number;totalDebit:string;totalCredit:string;balanced:boolean};
type Observation={periodId:string;locked:boolean;evidenceFingerprint:string;sealedJournalCount:number;totalDebit:string;totalCredit:string;balanced:boolean};
const current=(q:Read<unknown>)=>q.isSuccess&&!q.isFetching&&!q.isPaused&&q.dataUpdatedAt>0;
export function closeReviewSelection<T extends Observation>(companyId:string,periodId:string,requested:boolean,master:Read<{periods:readonly Period[]}>,report:Read<{balance:Balance}>,review:Read<T>){
 const period=master.data?.periods.find(p=>p.id===periodId&&p.companyId===companyId), balance=report.data?.balance;
 const ready=!!(periodId&&period&&balance&&current(master)&&current(report)&&balance.periodId===periodId&&balance.locked===(period.closedAt!==null)&&balance.balanced);
 const v=review.data;
 const facts=ready&&requested&&v&&current(review)&&master.dataUpdatedAt<=review.dataUpdatedAt&&report.dataUpdatedAt<=review.dataUpdatedAt&&v.periodId===periodId&&v.locked===balance!.locked&&v.balanced&&v.sealedJournalCount===balance!.journalCount&&v.totalDebit===balance!.totalDebit&&v.totalCredit===balance!.totalCredit&&/^[a-f0-9]{64}$/.test(v.evidenceFingerprint)?v:undefined;
 return {ready,facts,canLock:ready&&period!.closedAt===null&&(!requested||!!facts)};
}
