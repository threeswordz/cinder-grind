/** Exact tuple comparison only. Never establishes bank assignment or settlement. */
export type BankTuple=Readonly<{date:string;direction:string;satang:string;reference:string|null}>;
type Entry=Readonly<{row:BankTuple;index:number}>;
type Reason='MISSING_REFERENCE'|'AMBIGUOUS'|'NO_EXACT_CANDIDATE';
const key=(row:BankTuple)=>row.reference===null?null:JSON.stringify([row.date,row.direction,row.satang,row.reference]);
function groups(entries:readonly Entry[]){
 const result=new Map<string,Entry[]>();
 for(const entry of entries){const k=key(entry.row);if(k!==null){const g=result.get(k)??[];g.push(entry);result.set(k,g);}}
 return result;
}
export function exactBankCandidates(bank:readonly Entry[],payments:readonly Entry[]){
 const left=groups(bank),right=groups(payments),matched=new Set<number>();
 const matches:{bankRow:number;paymentRow:number}[]=[],bankUnresolved:{row:number;reason:Reason}[]=[],paymentUnresolved:{row:number;reason:Reason}[]=[];
 const reason=(k:string|null,a:number,b:number):Reason=>k===null?'MISSING_REFERENCE':a>1||b>1?'AMBIGUOUS':'NO_EXACT_CANDIDATE';
 for(const entry of bank){
  const k=key(entry.row),a=k===null?[]:left.get(k)??[],b=k===null?[]:right.get(k)??[];
  if(a.length===1&&b.length===1){matches.push({bankRow:entry.index,paymentRow:b[0]!.index});matched.add(b[0]!.index);}
  else bankUnresolved.push({row:entry.index,reason:reason(k,a.length,b.length)});
 }
 for(const entry of payments){
  if(matched.has(entry.index))continue;
  const k=key(entry.row);paymentUnresolved.push({row:entry.index,reason:reason(k,k===null?0:left.get(k)?.length??0,k===null?0:right.get(k)?.length??0)});
 }
 return {matches,bankUnresolved,paymentUnresolved};
}
