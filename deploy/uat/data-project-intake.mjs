// DATA01–02: synthetic mapped project graph; Company/status are lookup only.
// Explicit active flags required; no CSV coercion, actual import or service writes.
export function planProjectIntake(source,target){
 const defs={
 company:{key:['companyCode'],fields:{companyCode:50,isActive:'bool'}},
 customer:{key:['companyCode','customerCode'],fields:{companyCode:50,customerCode:50,customerName:200,isActive:'bool'}},
 statusReference:{key:['companyCode','entityType','statusCode'],fields:{companyCode:50,entityType:'PROJECT',statusCode:80,isActive:'bool'}},
 project:{key:['companyCode','projectCode'],fields:{companyCode:50,projectCode:50,projectName:200,customerCode:50,statusCode:80,contractValue:'money',contractCurrencyCode:'THB',plannedStartDate:'date',plannedCompletionDate:'date',location:-500,description:-10000,isActive:'bool'}},
 warehouse:{key:['companyCode','warehouseCode'],fields:{companyCode:50,warehouseCode:80,warehouseName:200,projectCode:-50,isSiteWarehouse:'bool',location:-500,isActive:'bool'}},
 wbs:{key:['companyCode','projectCode','wbsCode'],fields:{companyCode:50,projectCode:50,wbsCode:80,wbsName:200,parentWbsCode:-80,isActive:'bool'}},
 costCode:{key:['companyCode','costCode'],fields:{companyCode:50,costCode:80,costName:200,isActive:'bool'}}
 };
 const kinds=Object.keys(defs),issues=[], lookupOnly=new Set(['company','statusReference']);
 const shape=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v))&&Reflect.ownKeys(v).length===keys.length&&keys.every(k=>{const p=Object.getOwnPropertyDescriptor(v,k);return p?.enumerable&&Object.hasOwn(p,'value');});
 const safe=(v,n)=>typeof v==='string'&&v.length>0&&v.length<=n&&v===v.trim()&&v===v.normalize('NFC')&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\uD800-\uDFFF]/u.test(v)&&!/^[=+\-@\uFEFF]/u.test(v);
 const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&v.slice(0,4)!=='0000'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
 const valid=(v,t)=>t==='bool'?typeof v==='boolean':t==='date'?date(v):t==='money'?typeof v==='string'&&/^(0|[1-9]\d{0,15})\.\d{2}$/.test(v):typeof t==='number'?(t<0&&v===null)||safe(v,Math.abs(t)):v===t;
 const key=(a)=>JSON.stringify(a);
 const fail=(side,kind,row,code,field)=>issues.push({side,kind,row,code,...(field?{field}:{})});
 function index(snapshot,side){
  const out=Object.fromEntries(kinds.map(k=>[k,new Map()]));
  if(!shape(snapshot,kinds)){fail(side,'snapshot',0,'SNAPSHOT_SHAPE');return out;}
  for(const kind of kinds){
   const rows=snapshot[kind],d=defs[kind],fields=Object.keys(d.fields);
   if(!Array.isArray(rows)||rows.length>5000){fail(side,kind,0,'ROW_LIMIT_OR_SHAPE');continue;}
   for(let i=0;i<rows.length;i++){
    const row=rows[i],n=i+1;
    if(!shape(row,fields)){fail(side,kind,n,'ROW_SHAPE');continue;}
    let ok=true;
    for(const f of fields)if(!valid(row[f],d.fields[f])){fail(side,kind,n,'INVALID_FIELD',f);ok=false;}
    if(typeof row.companyCode!=='string'||!/^SYN_[A-Z0-9_]+$/.test(row.companyCode)){fail(side,kind,n,'SYNTHETIC_COMPANY_REQUIRED','companyCode');ok=false;}
    if(!ok)continue;
    const id=key(d.key.map(f=>row[f]));
    if(out[kind].has(id)){fail(side,kind,n,'DUPLICATE_KEY');continue;}
    out[kind].set(id,{row:{...row},n});
   }
  }
  return out;
 }
 const a=index(source,'source'),b=index(target,'target');
 const counts=Object.fromEntries(kinds.map(k=>[k,{source:a[k].size,target:b[k].size,new:0,unchanged:0,conflict:0,targetOnly:0}]));
 const merged=Object.fromEntries(kinds.map(k=>[k,new Map(b[k])]));
 for(const k of kinds){
  const d=defs[k];
  for(const [id,item] of a[k]){
   const old=b[k].get(id);
   if(!old){if(lookupOnly.has(k)){fail('source',k,item.n,'LOOKUP_ONLY_REFERENCE_MISSING');counts[k].conflict++;}else{counts[k].new++;merged[k].set(id,item);}}
   else if(Object.keys(d.fields).every(f=>item.row[f]===old.row[f]))counts[k].unchanged++;
   else{counts[k].conflict++;fail('source',k,item.n,'EXISTING_RECORD_DIFFERS');}
  }
  for(const id of b[k].keys())if(!a[k].has(id))counts[k].targetOnly++;
 }
 function check(tables,side,refs){
  const find=(k,...v)=>refs[k].get(key(v))?.row;
  for(const k of kinds.filter(k=>k!=='company'))for(const {row,n} of tables[k].values()){
   const c=row.companyCode,p=row.projectCode;
   if(!find('company',c)?.isActive)fail(side,k,n,'COMPANY_REFERENCE_NOT_ACTIVE');
   if(k==='project'){
    if(!find('customer',c,row.customerCode)?.isActive)fail(side,k,n,'CUSTOMER_REFERENCE_NOT_ACTIVE');
    if(!find('statusReference',c,'PROJECT',row.statusCode)?.isActive)fail(side,k,n,'STATUS_REFERENCE_NOT_ACTIVE');
    if(row.plannedStartDate>row.plannedCompletionDate)fail(side,k,n,'DATE_ORDER');
   }
   if(k==='warehouse'){
    if(row.isSiteWarehouse!==(p!==null))fail(side,k,n,'WAREHOUSE_PROJECT_SHAPE');
    if(p!==null&&!find('project',c,p)?.isActive)fail(side,k,n,'PROJECT_REFERENCE_NOT_ACTIVE');
   }
   if(k==='wbs'){
    if(!find('project',c,p)?.isActive)fail(side,k,n,'PROJECT_REFERENCE_NOT_ACTIVE');
    if(row.parentWbsCode!==null&&!find('wbs',c,p,row.parentWbsCode)?.isActive)fail(side,k,n,'WBS_PARENT_NOT_ACTIVE');
   }
  }
 }
 check(b,'target',b);check(a,'source',merged);
 const sites=new Set();
 for(const [id,{row,n}] of merged.warehouse){
  if(!row.isActive||!row.isSiteWarehouse||row.projectCode===null)continue;
  const p=key([row.companyCode,row.projectCode]);
  if(sites.has(p))fail(a.warehouse.has(id)?'source':'target','warehouse',n,'MULTIPLE_ACTIVE_SITE_WAREHOUSES');
  sites.add(p);
 }
 // Iterative graph traversal with memoization; no recursion or quadratic parent walks.
 const finished=new Set();
 for(const [id,{row,n}] of merged.wbs){
  if(finished.has(id))continue;
  const chain=new Set();let cur=id;
  while(cur!==null&&!finished.has(cur)){
   if(chain.has(cur)){fail(a.wbs.has(id)?'source':'target','wbs',n,'WBS_PARENT_CYCLE');break;}
   chain.add(cur);
   const w=merged.wbs.get(cur)?.row;
   cur=w&&w.parentWbsCode!==null?key([w.companyCode,w.projectCode,w.parentWbsCode]):null;
  }
  for(const v of chain)finished.add(v);
 }
 return {status:issues.length?'HOLD':'SYNTHETIC_PROJECT_PLAN_ONLY',counts,issues,writeCount:0,actualImport:false,productionAuthorized:false};
}
