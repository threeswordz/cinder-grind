// Arithmetic reconciliation of the current report, not accounting recognition or close authorization.
type CashRow = {
  id: string; currencyCode: string; paymentDirection: string; amount: string;
  inflowAmount: string; outflowAmount: string; signedAmount: string;
  allocatedAmount: string; unallocatedAmount: string; settlementStatus: string;
  allocations: readonly { allocatedAmount: string; targetType: string; targetId: string }[];
};
type CashReport = {
  baseCurrencyCode: string;
  totals: { inflowAmount: string; outflowAmount: string; netCashFlow: string };
  rows: readonly CashRow[];
};
const SCALE = 100n;
function units(value: string): bigint | null {
  if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d{0,29})(?:\.\d{1,2})?$/.test(value)) return null;
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.');
  if (whole === undefined) return null;
  const amount = BigInt(whole) * SCALE + BigInt(fraction.padEnd(2, '0'));
  return negative ? -amount : amount;
}
export function reconcileCashFlow(report: CashReport): boolean {
  if (!/^[A-Z]{3}$/.test(report.baseCurrencyCode)) return false;
  const seen = new Set<string>();
  let inflow = 0n, outflow = 0n, net = 0n;
  for (const row of report.rows) {
    if (!row.id || seen.has(row.id) || row.currencyCode !== report.baseCurrencyCode) return false;
    seen.add(row.id);
    const amount = units(row.amount), received = units(row.inflowAmount), paid = units(row.outflowAmount);
    const signed = units(row.signedAmount), allocated = units(row.allocatedAmount), unallocated = units(row.unallocatedAmount);
    if (amount === null || received === null || paid === null || signed === null || allocated === null || unallocated === null ||
        amount <= 0n || allocated < 0n || unallocated < 0n || amount - allocated !== unallocated) return false;
    if (row.paymentDirection === 'INBOUND') {
      if (received !== amount || paid !== 0n || signed !== amount) return false;
    } else if (row.paymentDirection === 'OUTBOUND') {
      if (received !== 0n || paid !== amount || signed !== -amount) return false;
    } else return false;
    let allocationTotal = 0n;
    const targets = new Set<string>();
    for (const allocation of row.allocations) {
      // Match existing allocation direction and per-payment target uniqueness.
      if(typeof allocation.targetId!=='string'||!allocation.targetId.trim()||
        (row.paymentDirection==='INBOUND'?allocation.targetType!=='CLIENT_INVOICE':!['SUPPLIER_INVOICE','SUBCONTRACT_CERTIFICATION'].includes(allocation.targetType)))return false;
      const identity=JSON.stringify([allocation.targetType,allocation.targetId]);
      if(targets.has(identity))return false;targets.add(identity);
      const value = units(allocation.allocatedAmount);
      if (value === null || value <= 0n) return false;
      allocationTotal += value;
    }
    if (allocationTotal !== allocated) return false;
    const expectedStatus = allocated === 0n ? 'UNALLOCATED' : unallocated === 0n ? 'FULLY_ALLOCATED' : 'PARTIALLY_ALLOCATED';
    if (row.settlementStatus !== expectedStatus) return false;
    inflow += received; outflow += paid; net += signed;
  }
  return units(report.totals.inflowAmount) === inflow && units(report.totals.outflowAmount) === outflow &&
    units(report.totals.netCashFlow) === net && net === inflow - outflow;
}

type RegisterPayment={id:string;companyId:string;projectId:string;paymentNumber:string;paymentDate:string;paymentDirection:string;currencyCode:string;amount:string;state:string;cancelledAt:string|null;
 supplierAllocations:readonly {allocatedAmount:string;supplierInvoice:{id:string}}[];
 clientAllocations:readonly {allocatedAmount:string;clientInvoice:{id:string}}[];
 subcontractAllocations:readonly {allocatedAmount:string;subcontractCertification:{id:string}}[]};
type ScopedCashReport=CashReport&{rows:readonly (CashRow&{paymentNumber:string;paymentDate:string})[]};
function day(value:string):string|null{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}(?:T00:00:00\.000Z)?$/.test(value))return null;
 const date=value.slice(0,10),parsed=new Date(date+'T00:00:00.000Z');
 return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===date?date:null;
}
// Match the existing cash-flow service's final-approved/non-cancelled population
// and inclusive UI date filters. Separate reads may race; hold rather than infer
// missing rows or claim that they form a single transactional snapshot.
export function reconcileCashFlowRegister(projectId:string,report:ScopedCashReport,register:readonly RegisterPayment[]|undefined,fromDate:string,toDate:string):boolean{
 if(!projectId||!register||!reconcileCashFlow(report)||(fromDate&&day(fromDate)!==fromDate)||(toDate&&day(toDate)!==toDate)||(fromDate&&toDate&&fromDate>toDate))return false;
 const seen=new Set<string>(),companies=new Set<string>(),included=new Map<string,RegisterPayment>();
 for(const p of register){
  const date=day(p.paymentDate);
  if(!p.id||seen.has(p.id)||p.projectId!==projectId||!p.companyId||!date)return false;
  seen.add(p.id);companies.add(p.companyId);
  if(p.state==='APPROVED'&&p.cancelledAt===null&&(!fromDate||date>=fromDate)&&(!toDate||date<=toDate)){
   if(p.currencyCode!==report.baseCurrencyCode)return false;
   included.set(p.id,p);
  }
 }
 if(companies.size>1||included.size!==report.rows.length)return false;
 for(const r of report.rows){
  const p=included.get(r.id);
  if(!p||p.paymentNumber!==r.paymentNumber||day(p.paymentDate)!==day(r.paymentDate)||p.paymentDirection!==r.paymentDirection||p.currencyCode!==r.currencyCode||units(p.amount)!==units(r.amount))return false;
  const trace=new Map<string,bigint>();
  for(const [type,id,amount] of [
   ...p.supplierAllocations.map(a=>['SUPPLIER_INVOICE',a.supplierInvoice.id,a.allocatedAmount] as const),
   ...p.clientAllocations.map(a=>['CLIENT_INVOICE',a.clientInvoice.id,a.allocatedAmount] as const),
   ...p.subcontractAllocations.map(a=>['SUBCONTRACT_CERTIFICATION',a.subcontractCertification.id,a.allocatedAmount] as const),
  ]){
   const key=JSON.stringify([type,id]),value=units(amount);
   if(!id||trace.has(key)||value===null||value<=0n)return false;
   trace.set(key,value);
  }
  if(trace.size!==r.allocations.length||r.allocations.some(a=>trace.get(JSON.stringify([a.targetType,a.targetId]))!==units(a.allocatedAmount)))return false;
 }
 return true;
}
