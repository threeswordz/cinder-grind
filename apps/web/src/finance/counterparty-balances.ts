type Balance = {id:string;currencyCode:string;totalAmount:string;allocatedAmount:string;outstandingAmount:string};
type Party = {id:string;code:string;name:string};
const scale=1000000000000000000n;
function units(v:string):bigint|null {
 if(typeof v!=='string'||! /^-?(?:0|[1-9]\d{0,29})(?:\.\d{1,18})?$/.test(v))return null;
 const neg=v.startsWith('-'),[w,f='']=(neg?v.slice(1):v).split('.');
 const n=BigInt(w!)*scale+BigInt(f.padEnd(18,'0'));return neg?-n:n;
}
function format(n:bigint):string {
 const a=n<0n?-n:n;return `${n<0n?'-':''}${a/scale}.${(a%scale).toString().padStart(18,'0').replace(/0+$/,'').padEnd(2,'0')}`;
}
/** Current authorized invoice observations only. Never net a negative balance into the collection/payment queue. */
export function summarizeCounterpartyBalances<T extends Balance>(rows:readonly T[],partyOf:(row:T)=>Party){
 const ids=new Set<string>(),parties=new Map<string,Party>();
 const groups=new Map<string,{party:Party;currencyCode:string;positive:bigint;negative:bigint;net:bigint;openCount:number;negativeCount:number;settledCount:number}>();
 for(const row of rows){
  const party=partyOf(row),total=units(row.totalAmount),allocated=units(row.allocatedAmount),balance=units(row.outstandingAmount);
  if(!row.id||ids.has(row.id)||! /^[A-Z]{3}$/.test(row.currencyCode)||!party||!party.id||!party.code||!party.name||total===null||allocated===null||balance===null||total<0n||allocated<0n||total-allocated!==balance)return null;
  const prior=parties.get(party.id);if(prior&&(prior.code!==party.code||prior.name!==party.name))return null;
  parties.set(party.id,party);ids.add(row.id);
  const key=JSON.stringify([party.id,row.currencyCode]);
  const g=groups.get(key)??{party,currencyCode:row.currencyCode,positive:0n,negative:0n,net:0n,openCount:0,negativeCount:0,settledCount:0};
  g.net+=balance;
  if(balance>0n){g.positive+=balance;g.openCount++;}else if(balance<0n){g.negative+=balance;g.negativeCount++;}else g.settledCount++;
  groups.set(key,g);
 }
 return [...groups.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,g])=>({partyId:g.party.id,code:g.party.code,name:g.party.name,currencyCode:g.currencyCode,positiveOutstanding:format(g.positive),negativeOutstanding:format(g.negative),netOutstanding:format(g.net),openCount:g.openCount,negativeCount:g.negativeCount,settledCount:g.settledCount}));
}
