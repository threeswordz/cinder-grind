import type {SplitDraftTarget} from './payment-create-custody';
export type SplitRow = {source:string;amount:string};
const minor=(value:string)=>{
  if(!/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,2})?$/.test(value))return null;
  const [whole,fraction='']=value.split('.');
  const units=BigInt(whole!)*100n+BigInt(fraction.padEnd(2,'0'));
  return units>0n?units:null;
};
// UI convenience only; the API rechecks live authority and locks every source.
export function reviewedSplitDraft(total:string,rows:readonly SplitRow[],choices:readonly {value:string}[]):SplitDraftTarget[]|null {
  const expected=minor(total);
  if(expected===null||rows.length<2||rows.length>25)return null;
  let sum=0n;
  const targets:SplitDraftTarget[]=[];
  const seen=new Set<string>();
  for(const row of rows){
    if(seen.has(row.source)||!choices.some(c=>c.value===row.source))return null;
    const [targetType,targetId,...rest]=row.source.split(':');
    if(!targetId||rest.length||!(targetType==='SUPPLIER_INVOICE'||targetType==='CLIENT_INVOICE'||targetType==='SUBCONTRACT_CERTIFICATION'))return null;
    const units=minor(row.amount);
    if(units===null)return null;
    seen.add(row.source);sum+=units;
    targets.push({targetType,targetId,amount:(units/100n).toString()+'.'+(units%100n).toString().padStart(2,'0')});
  }
  if(sum!==expected||new Set(targets.map(t=>t.targetType)).size!==1)return null;
  return targets.sort((a,b)=>a.targetId.localeCompare(b.targetId));
}
