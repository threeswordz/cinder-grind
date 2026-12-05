export function movementCsv(report,expectedPeriod){
  // Only synthetic, exact movement reports; not statements or opening balances.
  const fail=()=>{throw Error('ACC08_EXPORT_INVALID');};
  const shape=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
  const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
  const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  const satang=v=>{
    if(typeof v!=='string'||!/^(-?)(0|[1-9]\d{0,24})\.\d{2}$/.test(v)||v==='-0.00')return fail();
    const neg=v[0]==='-',digits=(neg?v.slice(1):v).replace('.','');
    return BigInt(digits)*(neg?-1n:1n);
  };
  const cell=v=>{
    // Quotes prevent delimiters and embedded quotes from becoming cells.
    // Prefix formula-like text even with Unicode whitespace/BOM.
    if(typeof v!=='string'||/[\u0000-\u001f\u007f]/u.test(v))return fail();
    return '"'+(/^[\s\uFEFF]*[=+\-@]/u.test(v)?"'":"")+v.replace(/"/g,'""')+'"';
  };
  if(!shape(report,['periodId','startDate','endDate','locked','syntheticOnly','basis','currencyCode','journalCount','rows','totalDebit','totalCredit','balanced'])||
    !uuid(report.periodId)||report.periodId!==expectedPeriod||!date(report.startDate)||!date(report.endDate)||report.startDate>report.endDate||
    typeof report.locked!=='boolean'||report.syntheticOnly!==true||report.basis!=='PERIOD_MOVEMENTS_ONLY'||report.currencyCode!=='THB'||report.balanced!==true||
    !Number.isInteger(report.journalCount)||report.journalCount<0||report.journalCount>1000||
    !Array.isArray(report.rows)||report.rows.length>1000||(report.journalCount===0)!==(report.rows.length===0))return fail();
  const ids=new Set(),codes=new Set();let debit=0n,credit=0n;
  const lines=['basis,currency,period_start,period_end,period_locked,account_code,account_name,account_type,debit,credit,net_debit_minus_credit'];
  const metadata=[report.basis,report.currencyCode,report.startDate,report.endDate,String(report.locked)].map(cell).join(',');
  for(const row of report.rows){
    if(!shape(row,['accountId','accountCode','accountName','accountType','debit','credit','net'])||!uuid(row.accountId)||ids.has(row.accountId)||
      typeof row.accountCode!=='string'||!/^SYN-[A-Z0-9-]{1,46}$/.test(row.accountCode)||codes.has(row.accountCode)||
      typeof row.accountName!=='string'||!row.accountName.trim()||row.accountName.length>200||!['ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE'].includes(row.accountType))return fail();
    ids.add(row.accountId);codes.add(row.accountCode);
    const d=satang(row.debit),c=satang(row.credit),n=satang(row.net);
    if(d<0n||c<0n||d+c===0n||d-c!==n)return fail();
    debit+=d;credit+=c;
    lines.push([metadata,cell(row.accountCode),cell(row.accountName),cell(row.accountType),row.debit,row.credit,row.net].join(','));
  }
  if(debit!==credit||debit!==satang(report.totalDebit)||credit!==satang(report.totalCredit))return fail();
  // Header + explicit metadata even for zero activity. No account UUIDs.
  lines.push([metadata,cell('TOTAL'),cell(''),cell(''),report.totalDebit,report.totalCredit,'0.00'].join(','));
  return lines.join('\r\n')+'\r\n';
}
