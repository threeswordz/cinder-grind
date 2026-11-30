// DATA02: synthetic raw Cost BOQ differential planner only. No amount rounding,
// Client BOQ buffer, revision, approval, real import or canonical service writes.
export function planCostBoqIntake(source,target,refs){
 const defs={
 header:{key:['companyCode','projectCode'],fields:{companyCode:50,projectCode:50,boqName:200,currencyCode:'THB'}},
 section:{key:['companyCode','projectCode','sectionCode'],fields:{companyCode:50,projectCode:50,sectionCode:80,sectionName:200,sortOrder:'order',isActive:'bool'}},
 line:{key:['companyCode','projectCode','itemCode'],fields:{companyCode:50,projectCode:50,sectionCode:80,itemCode:80,description:500,quantity:'decimal',uomCode:30,rate:'decimal',wbsCode:-80,costCode:-80,sortOrder:'order',isActive:'bool'}}
 };
 const refDefs={project:['companyCode','projectCode'],uom:['companyCode','uomCode'],wbs:['companyCode','projectCode','wbsCode'],costCode:['companyCode','costCode']};
 const kinds=Object.keys(defs),issues=[];
 const shape=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v))&&Reflect.ownKeys(v).length===keys.length&&keys.every(k=>{const p=Object.getOwnPropertyDescriptor(v,k);return p?.enumerable&&Object.hasOwn(p,'value');});
 const safe=(v,n)=>typeof v==='string'&&v.length>0&&v.length<=n&&v===v.trim()&&v===v.normalize('NFC')&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\uD800-\uDFFF]/u.test(v)&&!/^[=+\-@\uFEFF]/u.test(v);
 const valid=(v,t)=>t==='bool'?typeof v==='boolean':t==='order'?Number.isInteger(v)&&v>=0&&v<=2147483647:t==='decimal'?typeof v==='string'&&/^(0|[1-9]\d{0,13})\.\d{4}$/.test(v):typeof t==='number'?(t<0&&v===null)||safe(v,Math.abs(t)):v===t;
 const key=a=>JSON.stringify(a), syn=v=>typeof v==='string'&&/^SYN_[A-Z0-9_]+$/.test(v);
 const fail=(side,kind,row,code,field)=>issues.push({side,kind,row,code,...(field?{field}:{})});
 function index(snapshot,side){
  const out=Object.fromEntries(kinds.map(k=>[k,new Map()]));
  if(!shape(snapshot,kinds)){fail(side,'snapshot',0,'SNAPSHOT_SHAPE');return out;}
  for(const k of kinds){
   const rows=snapshot[k],d=defs[k],fields=Object.keys(d.fields);
   if(!Array.isArray(rows)||rows.length>5000){fail(side,k,0,'ROW_LIMIT_OR_SHAPE');continue;}
   for(let i=0;i<rows.length;i++){
    const row=rows[i],n=i+1;
    if(!shape(row,fields)){fail(side,k,n,'ROW_SHAPE');continue;}
    let ok=true;
    for(const f of fields)if(!valid(row[f],d.fields[f])){ok=false;fail(side,k,n,'INVALID_FIELD',f);}
    if(!syn(row.companyCode)){ok=false;fail(side,k,n,'SYNTHETIC_COMPANY_REQUIRED');}
    if(!ok)continue;
    const id=key(d.key.map(f=>row[f]));
    if(out[k].has(id)){fail(side,k,n,'DUPLICATE_KEY');continue;}
    out[k].set(id,{row:{...row},n});
   }
  }
  return out;
 }
 const look=Object.fromEntries(Object.keys(refDefs).map(k=>[k,new Map()]));
 if(!shape(refs,Object.keys(refDefs)))fail('reference','snapshot',0,'SNAPSHOT_SHAPE');
 else for(const [k,keys] of Object.entries(refDefs)){
  const rows=refs[k],fields=[...keys,'isActive',...(k==='uom'?['decimalPlaces']:[])];
  if(!Array.isArray(rows)||rows.length>5000){fail('reference',k,0,'ROW_LIMIT_OR_SHAPE');continue;}
  for(let i=0;i<rows.length;i++){
   const row=rows[i],n=i+1;
   if(!shape(row,fields)||!syn(row.companyCode)||keys.some(f=>!safe(row[f],f==='uomCode'?30:f==='companyCode'||f==='projectCode'?50:80))||typeof row.isActive!=='boolean'||(k==='uom'&&(!Number.isInteger(row.decimalPlaces)||row.decimalPlaces<0||row.decimalPlaces>4))){fail('reference',k,n,'INVALID_REFERENCE');continue;}
   const id=key(keys.map(f=>row[f]));
   if(look[k].has(id)){fail('reference',k,n,'DUPLICATE_KEY');continue;}
   look[k].set(id,{...row});
  }
 }
 const a=index(source,'source'),b=index(target,'target');
 const counts=Object.fromEntries(kinds.map(k=>[k,{source:a[k].size,target:b[k].size,new:0,unchanged:0,conflict:0,targetOnly:0}]));
 const merged=Object.fromEntries(kinds.map(k=>[k,new Map(b[k])]));
 for(const k of kinds){
  for(const [id,item] of a[k]){
   const old=b[k].get(id);
   if(!old){counts[k].new++;merged[k].set(id,item);}
   else if(Object.keys(defs[k].fields).every(f=>item.row[f]===old.row[f]))counts[k].unchanged++;
   else{counts[k].conflict++;fail('source',k,item.n,'EXISTING_RECORD_DIFFERS');}
  }
  for(const id of b[k].keys())if(!a[k].has(id))counts[k].targetOnly++;
 }
 function check(tables,side,available){
  for(const k of kinds)for(const {row,n} of tables[k].values()){
   const c=row.companyCode,p=row.projectCode;
   if(!look.project.get(key([c,p]))?.isActive)fail(side,k,n,'PROJECT_REFERENCE_NOT_ACTIVE');
   if(k!=='header'&&!available.header.has(key([c,p])))fail(side,k,n,'HEADER_REFERENCE_MISSING');
   if(k==='line'){
    if(!available.section.get(key([c,p,row.sectionCode]))?.row.isActive)fail(side,k,n,'SECTION_REFERENCE_NOT_ACTIVE');
    const uom=look.uom.get(key([c,row.uomCode]));
    if(!uom?.isActive)fail(side,k,n,'UOM_REFERENCE_NOT_ACTIVE');
    else if(/[1-9]/.test(row.quantity.split('.')[1].slice(uom.decimalPlaces)))fail(side,k,n,'UOM_PRECISION_MISMATCH');
    if(row.wbsCode!==null&&!look.wbs.get(key([c,p,row.wbsCode]))?.isActive)fail(side,k,n,'WBS_REFERENCE_NOT_ACTIVE');
    if(row.costCode!==null&&!look.costCode.get(key([c,row.costCode]))?.isActive)fail(side,k,n,'COST_CODE_REFERENCE_NOT_ACTIVE');
    // Decimal(20,4) capacity guard only: leave rounding/amount calculation to canonical service.
    const qty=BigInt(row.quantity.replace('.','')),rate=BigInt(row.rate.replace('.',''));
    if(qty*rate>=(10n**24n-5000n))fail(side,k,n,'AMOUNT_CAPACITY_HOLD');
   }
  }
 }
 check(b,'target',b);check(a,'source',merged);
 return {status:issues.length?'HOLD':'SYNTHETIC_COST_BOQ_PLAN_ONLY',counts,issues,writeCount:0,actualImport:false,approvalCreated:false,productionAuthorized:false};
}
