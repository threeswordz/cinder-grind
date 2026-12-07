type CashMonthRow = {id:string;currencyCode:string;paymentDate:string;paymentDirection:string;amount:string;allocatedAmount:string;unallocatedAmount:string};
const cents=(value:string):bigint|null=>{
 if(typeof value!=='string'||! /^(0|[1-9]\d{0,29})(\.\d{1,2})?$/.test(value))return null;
 const [w,f='']=value.split('.');return BigInt(w!)*100n+BigInt(f.padEnd(2,'0'));
};
const format=(value:bigint)=>{const a=value<0n?-value:value;return `${value<0n?'-':''}${a/100n}.${(a%100n).toString().padStart(2,'0')}`;};
/** Group current reconciled approved payment evidence, not a bank statement or period-close balance. */
export function summarizeCashFlowMonths(currencyCode:string,rows:readonly CashMonthRow[]){
 if(!/^[A-Z]{3}$/.test(currencyCode))return null;
 const seen=new Set<string>();
 const months=new Map<string,{inflow:bigint;outflow:bigint;allocatedIn:bigint;unallocatedIn:bigint;allocatedOut:bigint;unallocatedOut:bigint;inCount:number;outCount:number}>();
 for(const row of rows){
  const date=typeof row.paymentDate==='string'&&/^\d{4}-\d{2}-\d{2}(?:T00:00:00\.000Z)?$/.test(row.paymentDate)?row.paymentDate.slice(0,10):'';
  const parsed=new Date(date+'T00:00:00.000Z');
  const amount=cents(row.amount),allocated=cents(row.allocatedAmount),unallocated=cents(row.unallocatedAmount);
  if(!row.id||seen.has(row.id)||row.currencyCode!==currencyCode||!date||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==date||amount===null||amount<=0n||allocated===null||unallocated===null||allocated+unallocated!==amount)return null;
  seen.add(row.id);const key=date.slice(0,7),m=months.get(key)??{inflow:0n,outflow:0n,allocatedIn:0n,unallocatedIn:0n,allocatedOut:0n,unallocatedOut:0n,inCount:0,outCount:0};
  if(row.paymentDirection==='INBOUND'){m.inflow+=amount;m.allocatedIn+=allocated;m.unallocatedIn+=unallocated;m.inCount++;}
  else if(row.paymentDirection==='OUTBOUND'){m.outflow+=amount;m.allocatedOut+=allocated;m.unallocatedOut+=unallocated;m.outCount++;}
  else return null;
  months.set(key,m);
 }
 return [...months.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([month,m])=>({month,currencyCode,inflow:format(m.inflow),outflow:format(m.outflow),net:format(m.inflow-m.outflow),allocatedIn:format(m.allocatedIn),unallocatedIn:format(m.unallocatedIn),allocatedOut:format(m.allocatedOut),unallocatedOut:format(m.unallocatedOut),inCount:m.inCount,outCount:m.outCount}));
}
