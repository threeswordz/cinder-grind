import type {selectXpBudgetSources,SourceLine} from './xp-budget-sources';
type Snapshot=ReturnType<typeof selectXpBudgetSources>;
type Totals={projectId:string;currencyCode:string;approvedBudgetLineTotal:string;approvedPoLineTotal:string};
type DimensionTotals=Totals&{wbsId:string|null;costCodeId:string|null};
type Amounts={budget:bigint;po:bigint};
const scale=100000000n;
function units(value:string):bigint{
 if(!/^[0-9]+(?:\.[0-9]{1,8})?$/.test(value))throw Error('XP_BUDGET_SOURCE_HOLD');
 const [whole,fraction='']=value.split('.');return BigInt(whole!)*scale+BigInt(fraction.padEnd(8,'0'));
}
function decimal(value:bigint){return (value/scale).toString()+'.'+(value%scale).toString().padStart(8,'0');}
const empty=():Amounts=>({budget:0n,po:0n});
function add<T extends object>(map:Map<string,T&Amounts>,key:string,fields:T,kind:keyof Amounts,amount:bigint){
 const row=map.get(key)??{...fields,...empty()};row[kind]+=amount;map.set(key,row);
}
function totals<T extends object>(value:T&Amounts):T&{approvedBudgetLineTotal:string;approvedPoLineTotal:string}{
 const {budget,po,...fields}=value;return {...fields,approvedBudgetLineTotal:decimal(budget),approvedPoLineTotal:decimal(po)} as T&{approvedBudgetLineTotal:string;approvedPoLineTotal:string};
}
// Raw source totals only: no tax/freight allocation, currency conversion,
// subcontract/direct cost/actual/paid rollup, reservation or budget headroom.
// Project totals and dimensions are separate projections of the same rows.
export function summarizeXpBudgetSources(snapshot:Snapshot){
 if(snapshot.completeBudgetAvailability!==false)throw Error('XP_BUDGET_SOURCE_HOLD');
 const projects=new Map<string,Omit<Totals,'approvedBudgetLineTotal'|'approvedPoLineTotal'>&Amounts>();
 const dimensions=new Map<string,Omit<DimensionTotals,'approvedBudgetLineTotal'|'approvedPoLineTotal'>&Amounts>();
 const seen=new Set<string>();
 function accumulate(projectId:string,currencyCode:string,line:SourceLine,kind:keyof Amounts){
  if(!projectId||!/^[A-Z]{3}$/.test(currencyCode)||!line.id||seen.has(line.id))throw Error('XP_BUDGET_SOURCE_HOLD');seen.add(line.id);
  const amount=units(line.amount),scope={projectId,currencyCode},dimension={...scope,wbsId:line.wbsId,costCodeId:line.costCodeId};
  add(projects,JSON.stringify([projectId,currencyCode]),scope,kind,amount);
  add(dimensions,JSON.stringify([projectId,currencyCode,line.wbsId,line.costCodeId]),dimension,kind,amount);
 }
 for(const b of snapshot.budgets){if(!b.currencyCode)throw Error('XP_BUDGET_SOURCE_HOLD');for(const l of b.lines)accumulate(b.projectId,b.currencyCode,l,'budget');}
 for(const c of snapshot.commitments)accumulate(c.projectId,c.currencyCode,c.line,'po');
 return {projects:[...projects.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([,r])=>totals(r)),
  dimensions:[...dimensions.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([,r])=>totals(r)),completeBudgetAvailability:false as const};
}
