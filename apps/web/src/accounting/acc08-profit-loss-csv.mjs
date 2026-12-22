import {movementCsv} from './acc08-movement-csv.mjs';

// Validate the complete same-snapshot report, including a per-account tie-out
// against its trial balance. Never use JS Number for financial arithmetic.
export function profitLossCsv(pair,expectedPeriod){
 const fail=()=>{throw Error('ACC08_PNL_RECONCILIATION_INVALID');};
 const shape=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
 const satang=v=>{if(typeof v!=='string'||!/^(-?)(0|[1-9]\d{0,24})\.\d{2}$/.test(v)||v==='-0.00')return fail();return BigInt(v.replace('.',''));};
 const cell=v=>{if(typeof v!=='string'||/[\u0000-\u001f\u007f]/u.test(v))return fail();return '"'+(/^[\s\uFEFF]*[=+\-@]/u.test(v)?"'":"")+v.replace(/"/g,'""')+'"';};
 if(!shape(pair,['balance','profitLoss']))return fail();
 const {balance,profitLoss:p}=pair;
 movementCsv(balance,expectedPeriod);
 const meta=['periodId','startDate','endDate','locked','syntheticOnly','basis','currencyCode','journalCount'];
 const amounts=['sourceTotalDebit','sourceTotalCredit','classifiedDebit','classifiedCredit','otherDebit','otherCredit','revenueMovement','expenseMovement','netIncomeMovement'];
 if(!shape(p,[...meta,'reportType','rows',...amounts])||meta.some(k=>p[k]!==balance[k])||p.reportType!=='PROFIT_LOSS_MOVEMENTS_ONLY'||!Array.isArray(p.rows)||p.rows.length>1000)return fail();
 const keys=['accountId','accountCode','accountName','accountType','debit','credit'];
 const expected=new Map(balance.rows.filter(r=>r.accountType==='REVENUE'||r.accountType==='EXPENSE').map(r=>[r.accountId,r]));
 let cd=0n,cc=0n,od=0n,oc=0n,revenue=0n,expense=0n;
 for(const r of balance.rows)if(!expected.has(r.accountId)){od+=satang(r.debit);oc+=satang(r.credit);}
 const prefix=[p.reportType,p.currencyCode,p.startDate,p.endDate,String(p.locked),String(p.journalCount)].map(cell).join(',');
 const accountLines=[];
 const lines=['report_type,currency,period_start,period_end,period_locked,sealed_journal_count,row_kind,account_code,account_name,account_type,debit,credit,movement'];
 for(const r of p.rows){
  if(!shape(r,[...keys,'movement']))return fail();
  const b=expected.get(r.accountId);
  if(!b||keys.some(k=>b[k]!==r[k]))return fail();
  expected.delete(r.accountId);
  const d=satang(r.debit),c=satang(r.credit),m=satang(r.movement);
  if(m!==(r.accountType==='REVENUE'?c-d:d-c))return fail();
  cd+=d;cc+=c;if(r.accountType==='REVENUE')revenue+=m;else expense+=m;
  accountLines.push({code:r.accountCode,line:[prefix,cell('ACCOUNT'),cell(r.accountCode),cell(r.accountName),cell(r.accountType),r.debit,r.credit,r.movement].join(',')});
 }
 if(expected.size||p.sourceTotalDebit!==balance.totalDebit||p.sourceTotalCredit!==balance.totalCredit||
    cd!==satang(p.classifiedDebit)||cc!==satang(p.classifiedCredit)||od!==satang(p.otherDebit)||oc!==satang(p.otherCredit)||
    cd+od!==satang(p.sourceTotalDebit)||cc+oc!==satang(p.sourceTotalCredit)||
    revenue!==satang(p.revenueMovement)||expense!==satang(p.expenseMovement)||revenue-expense!==satang(p.netIncomeMovement)||cc-cd!==revenue-expense)return fail();
 lines.push(...accountLines.sort((a,b)=>a.code<b.code?-1:a.code>b.code?1:0).map(r=>r.line));
 for(const [kind,d,c,m] of [
  ['CLASSIFIED',p.classifiedDebit,p.classifiedCredit,p.netIncomeMovement],
  ['OTHER',p.otherDebit,p.otherCredit,''],
  ['SOURCE_TOTAL',p.sourceTotalDebit,p.sourceTotalCredit,''],
  ['REVENUE','','',p.revenueMovement],['EXPENSE','','',p.expenseMovement],['NET_INCOME','','',p.netIncomeMovement]
 ])lines.push([prefix,cell(kind),'','','',d,c,m].join(','));
 return lines.join('\r\n')+'\r\n';
}
