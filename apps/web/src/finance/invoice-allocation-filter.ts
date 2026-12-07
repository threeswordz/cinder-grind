export type AllocationEvidenceFilter = 'all' | 'approved' | 'pending' | 'historical';
export function isAllocationEvidenceFilter(value: string): value is AllocationEvidenceFilter {
 return value === 'all' || value === 'approved' || value === 'pending' || value === 'historical';
}
export function filterInvoiceAllocations<T extends {state:string;paymentNumber:string}>(rows:readonly T[],filter:AllocationEvidenceFilter,search:string):T[]{
 const needle=search.trim().normalize('NFC').toLowerCase();
 return rows.filter(row=>{
  const matches=filter==='all'||(filter==='approved'&&row.state==='APPROVED')||
   (filter==='pending'&&(row.state==='DRAFT'||row.state==='SUBMITTED'))||
   (filter==='historical'&&(row.state==='REJECTED'||row.state==='CANCELLED'));
  return matches&&(!needle||row.paymentNumber.normalize('NFC').toLowerCase().includes(needle));
 });
}
