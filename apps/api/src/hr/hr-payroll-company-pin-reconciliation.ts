type Pin={batchId:string;revisionId:string;version:number;lineId:string};
type Scope={companyId:string;employeeId:string;projectId:string|null};
type Member={scope:Scope;rows:readonly {attendancePins:readonly Pin[]}[]};
const id=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
/** Reconcile persisted attendance identities across all authorized Company OT
 * members. Different employees may share a batch/revision; a batch cannot
 * belong to two Project/office scopes. No pay or eligibility inference. */
export function reconcileCompanyOvertimePins(companyId:string,members:readonly Member[]){
 const batches=new Map<string,string|null>(),revisions=new Map<string,string>(),versions=new Map<string,string>(),lines=new Set<string>();
 if(!id(companyId))return 'PAYROLL_COMPANY_CENSUS_MEMBER_MISMATCH' as const;
 for(const member of members){
  const s=member.scope;
  if(s.companyId!==companyId||!id(s.employeeId)||(s.projectId!==null&&!id(s.projectId)))return 'PAYROLL_COMPANY_CENSUS_MEMBER_MISMATCH' as const;
  for(const row of member.rows){
   if(!Array.isArray(row.attendancePins)||!row.attendancePins.length)return 'PAYROLL_COMPANY_CENSUS_MEMBER_MISMATCH' as const;
   for(const p of row.attendancePins){
    if(!p||!id(p.batchId)||!id(p.revisionId)||!id(p.lineId)||!Number.isSafeInteger(p.version)||p.version<1)return 'PAYROLL_COMPANY_CENSUS_MEMBER_MISMATCH' as const;
    if(lines.has(p.lineId))return 'PAYROLL_COMPANY_CENSUS_SHARED_PIN_HOLD' as const;
    const key=p.batchId+':'+p.version;
    if((batches.has(p.batchId)&&batches.get(p.batchId)!==s.projectId)||(revisions.has(p.revisionId)&&revisions.get(p.revisionId)!==key)||(versions.has(key)&&versions.get(key)!==p.revisionId))return 'PAYROLL_COMPANY_CENSUS_CONFLICTING_PIN_HOLD' as const;
    batches.set(p.batchId,s.projectId);revisions.set(p.revisionId,key);versions.set(key,p.revisionId);lines.add(p.lineId);
    if(lines.size>10000)return 'PAYROLL_CENSUS_BOUND_HOLD' as const;
   }
  }
 }
 return null;
}
