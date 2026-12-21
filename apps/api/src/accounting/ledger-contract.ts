/** ACC01 synthetic ledger domain only. Exact THB satang arithmetic. No
 * operational posting, bank movement, tax rule or account mapping activated. */
export type Side='DEBIT'|'CREDIT';
export type JournalLine=Readonly<{accountId:string;companyId:string;side:Side;amount:string}>;
const max=999999999999999999n;
export function thbSatang(amount:string):bigint {
  if(typeof amount!=='string'||!/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,2})?$/.test(amount))throw new Error('GL_AMOUNT_INVALID');
  const [whole,fraction='']=amount.split('.');
  const result=BigInt(whole!)*100n+BigInt(fraction.padEnd(2,'0'));
  if(result<=0n||result>max)throw new Error('GL_AMOUNT_INVALID');
  return result;
}
export function satangText(value:bigint):string {
  const abs=value<0n?-value:value;
  return (value<0n?'-':'')+(abs/100n).toString()+'.'+(abs%100n).toString().padStart(2,'0');
}
export function validateJournal(companyId:string,lines:readonly JournalLine[]) {
  if(!companyId||!Array.isArray(lines)||lines.length<2||lines.length>1000)throw new Error('GL_JOURNAL_INVALID');
  let debit=0n,credit=0n;
  for(const l of lines){
    if(!l.accountId||l.companyId!==companyId||!['DEBIT','CREDIT'].includes(l.side))throw new Error('GL_LINE_SCOPE_INVALID');
    const value=thbSatang(l.amount);
    if(l.side==='DEBIT')debit+=value;else credit+=value;
  }
  if(debit!==credit||debit>max)throw new Error('GL_JOURNAL_UNBALANCED');
  return {debit:satangText(debit),credit:satangText(credit)};
}
export function reverseJournal(companyId:string,lines:readonly JournalLine[]):JournalLine[]{
  validateJournal(companyId,lines);
  return lines.map(l=>({...l,side:l.side==='DEBIT'?'CREDIT':'DEBIT'}));
}
/** Caller resolves posted immutable journals only and enforces Company view. */
export function trialBalance(companyId:string,journals:readonly (readonly JournalLine[])[]) {
  const totals=new Map<string,{debit:bigint;credit:bigint}>();
  for(const journal of journals){
    validateJournal(companyId,journal);
    for(const l of journal){
      const total=totals.get(l.accountId)??{debit:0n,credit:0n};
      if(l.side==='DEBIT')total.debit+=thbSatang(l.amount);else total.credit+=thbSatang(l.amount);
      totals.set(l.accountId,total);
    }
  }
  return [...totals.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([accountId,t])=>({accountId,debit:satangText(t.debit),credit:satangText(t.credit),net:satangText(t.debit-t.credit)}));
}

/** ACC08 read-only report from the same sealed ACC01 journal rows.
 * A period's movements are not an opening/closing balance or a statutory report.
 * Only account identities from the caller's authorized Company snapshot qualify. */
export function trialBalanceExport(companyId:string,journals:readonly (readonly JournalLine[])[],accounts:readonly {id:string;companyId:string;code:string;name:string;accountType:string}[]) {
  const index=new Map<string,typeof accounts[number]>();
  for(const a of accounts){
    if(a.companyId!==companyId||!a.id||!a.code||!a.name||index.has(a.id))throw Error('GL_REPORT_ACCOUNT_INVALID');
    index.set(a.id,a);
  }
  let debit=0n,credit=0n;
  // Aggregate totals can exceed one journal's maximum; parse the already
  // validated aggregate decimal strings without imposing a per-line ceiling.
  const aggregate=(v:string)=>{if(!/^(0|[1-9][0-9]*)\.[0-9]{2}$/.test(v))throw Error('GL_REPORT_AMOUNT_INVALID');const [w,f]=v.split('.');return BigInt(w!)*100n+BigInt(f!);};
  const rows=trialBalance(companyId,journals).map(row=>{
    const a=index.get(row.accountId);if(!a)throw Error('GL_REPORT_ACCOUNT_INVALID');
    debit+=aggregate(row.debit);credit+=aggregate(row.credit);
    return {accountId:a.id,accountCode:a.code,accountName:a.name,accountType:a.accountType,debit:row.debit,credit:row.credit,net:row.net};
  }).sort((a,b)=>a.accountCode<b.accountCode?-1:a.accountCode>b.accountCode?1:a.accountId<b.accountId?-1:a.accountId>b.accountId?1:0);
  if(debit!==credit)throw Error('GL_REPORT_UNBALANCED');
  return {basis:'PERIOD_MOVEMENTS_ONLY' as const,currencyCode:'THB' as const,journalCount:journals.length,rows,
    totalDebit:satangText(debit),totalCredit:satangText(credit),balanced:true as const};
}

/** Read-only synthetic P&L movement report, using exactly the same sealed
 * journal/Company account facts as trialBalanceExport. Credit less debit is
 * revenue movement, debit less credit expense movement; neither is clamped.
 * Balance-sheet accounts contribute to the source totals but not to P&L.
 * This is not a statutory statement, opening/closing balance or close action. */
export function profitLossMovementExport(companyId:string,journals:readonly (readonly JournalLine[])[],accounts:readonly {id:string;companyId:string;code:string;name:string;accountType:string}[]) {
  if(!companyId||!Array.isArray(journals)||journals.length>1000||!Array.isArray(accounts)||accounts.length>1000)throw Error('GL_REPORT_SCOPE_INVALID');
  const source=trialBalanceExport(companyId,journals,accounts);
  const accountCodes=new Set<string>();
  for(const a of accounts){
    if(accountCodes.has(a.code)||!['ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE'].includes(a.accountType))throw Error('GL_REPORT_ACCOUNT_INVALID');
    accountCodes.add(a.code);
  }
  // Each string here was generated from already validated journal lines; a
  // period aggregate may exceed the maximum individual journal amount.
  const aggregate=(v:string)=>{if(!/^(0|[1-9][0-9]*)\.[0-9]{2}$/.test(v))throw Error('GL_REPORT_AMOUNT_INVALID');return BigInt(v.replace('.',''));};
  let revenue=0n,expense=0n,classifiedDebit=0n,classifiedCredit=0n,otherDebit=0n,otherCredit=0n;
  const rows=source.rows.flatMap(row=>{
    const debit=aggregate(row.debit),credit=aggregate(row.credit);
    if(row.accountType!=='REVENUE'&&row.accountType!=='EXPENSE'){
      otherDebit+=debit;otherCredit+=credit;return [];
    }
    const movement=row.accountType==='REVENUE'?credit-debit:debit-credit;
    if(row.accountType==='REVENUE')revenue+=movement;else expense+=movement;
    classifiedDebit+=debit;classifiedCredit+=credit;
    return [{accountId:row.accountId,accountCode:row.accountCode,accountName:row.accountName,accountType:row.accountType,
      debit:row.debit,credit:row.credit,movement:satangText(movement)}];
  });
  if(classifiedDebit+otherDebit!==aggregate(source.totalDebit)||classifiedCredit+otherCredit!==aggregate(source.totalCredit)||revenue-expense!==classifiedCredit-classifiedDebit)throw Error('GL_REPORT_UNBALANCED');
  return {basis:source.basis,currencyCode:source.currencyCode,reportType:'PROFIT_LOSS_MOVEMENTS_ONLY' as const,journalCount:source.journalCount,rows,
    sourceTotalDebit:source.totalDebit,sourceTotalCredit:source.totalCredit,classifiedDebit:satangText(classifiedDebit),classifiedCredit:satangText(classifiedCredit),
    otherDebit:satangText(otherDebit),otherCredit:satangText(otherCredit),revenueMovement:satangText(revenue),expenseMovement:satangText(expense),netIncomeMovement:satangText(revenue-expense)};
}
