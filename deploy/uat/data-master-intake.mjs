// DATA01–02: synthetic mapped master and Project/BOQ differential planning.
import {pathToFileURL} from 'node:url';
import {prepareSyntheticMasterBatch,rehearseSyntheticMasterBatch} from './data-master-batch.mjs';
import {masterSourceFingerprint} from './data-master-reconciliation-pin.mjs';

const definitions={
    company:{key:['companyCode'],fields:{companyCode:50,companyName:200,baseCurrencyCode:'THB',isActive:'bool'}},
    uom:{key:['companyCode','uomCode'],fields:{companyCode:50,uomCode:30,uomName:100,decimalPlaces:'precision',isActive:'bool'}},
    supplier:{key:['companyCode','supplierCode'],fields:{companyCode:50,supplierCode:50,supplierName:200,shortName:-100,isActive:'bool'}},
    employee:{key:['companyCode','employeeCode'],fields:{companyCode:50,employeeCode:50,employeeName:200,jobTitle:-150,isActive:'bool'}},
    material:{key:['companyCode','materialCode'],fields:{companyCode:50,materialCode:80,materialName:200,description:-10000,defaultUomCode:30,materialCategory:-150,isActive:'bool'}},
    documentType:{key:['companyCode','documentTypeCode'],fields:{companyCode:50,documentTypeCode:80,documentTypeName:150,isActive:'bool'}},
    customer:{key:['companyCode','customerCode'],fields:{companyCode:50,customerCode:50,customerName:200,isActive:'bool'}},
    status:{key:['companyCode','entityType','statusCode'],fields:{companyCode:50,entityType:'PROJECT',statusCode:80,isActive:'bool'}},
    project:{key:['companyCode','projectCode'],fields:{companyCode:50,projectCode:50,projectName:200,customerCode:50,statusCode:80,contractValue:'d2',contractCurrencyCode:'THB',plannedStartDate:'date',plannedCompletionDate:'date',location:-500,description:-10000,isActive:'bool'}},
    warehouse:{key:['companyCode','warehouseCode'],fields:{companyCode:50,warehouseCode:80,warehouseName:200,projectCode:-50,isSiteWarehouse:'bool',location:-500,isActive:'bool'}},
    wbs:{key:['companyCode','projectCode','wbsCode'],fields:{companyCode:50,projectCode:50,wbsCode:80,wbsName:200,parentWbsCode:-80,isActive:'bool'}},
    costCode:{key:['companyCode','costCode'],fields:{companyCode:50,costCode:80,costName:200,isActive:'bool'}},
    boq:{key:['companyCode','projectCode'],fields:{companyCode:50,projectCode:50,boqName:200,currencyCode:'THB'}},
    boqSection:{key:['companyCode','projectCode','sectionCode'],fields:{companyCode:50,projectCode:50,sectionCode:80,sectionName:200,sortOrder:'int32',isActive:'bool'}},
    boqItem:{key:['companyCode','projectCode','itemCode'],fields:{companyCode:50,projectCode:50,sectionCode:80,itemCode:80,description:500,quantity:'d4',uomCode:30,rate:'d4',wbsCode:80,costCode:80,sortOrder:'int32',isActive:'bool'}}
};
const kinds=Object.keys(definitions);
const maxRows=5000;
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
function shape(obj,keys){
  if(!plain(obj)||Reflect.ownKeys(obj).length!==keys.length)return false;
  return keys.every(k=>{const d=Object.getOwnPropertyDescriptor(obj,k);return d?.enumerable&&Object.hasOwn(d,'value');});
}

export function planMasterIntake(source,target){
  const issues=[];
  const safe=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max&&v.trim()===v&&v.normalize('NFC')===v&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\uD800-\uDFFF]/u.test(v)&&!/^[=+\-@\uFEFF]/u.test(v);
  const token=(d,row)=>JSON.stringify(d.key.map(k=>row[k]));
  const scaled=(v,n)=>{const [w,f='']=v.split('.');return BigInt(w)*10n**BigInt(n)+BigInt(f.padEnd(n,'0'));};
  const decimal=(v,n)=>{if(typeof v!=='string')return false;const m=/^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(v);return !!m&&m[1].length<=18-n&&(m[2]??'').length<=n;};
  const day=v=>typeof v==='string'&&/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v)&&!v.startsWith('0000')&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
  const canonical=(d,row)=>JSON.stringify(Object.entries(d.fields).map(([k,t])=>t==='d2'||t==='d4'?String(scaled(row[k],Number(t[1]))):row[k]));
  const fail=(side,kind,row,code,field)=>issues.push({side,kind,row,code,...(field?{field}:{})});
  function index(snapshot,side){
    const tables=Object.fromEntries(kinds.map(k=>[k,new Map()]));
    if(!shape(snapshot,kinds)){fail(side,'snapshot',0,'SNAPSHOT_SHAPE');return tables;}
    for(const kind of kinds){
      const rows=snapshot[kind],d=definitions[kind];
      if(!Array.isArray(rows)||rows.length>maxRows){fail(side,kind,0,'ROW_LIMIT_OR_SHAPE');continue;}
      for(const [i,row] of rows.entries()){
        if(!shape(row,Object.keys(d.fields))){fail(side,kind,i+1,'ROW_SHAPE');continue;}
        let valid=true;
        for(const [field,type] of Object.entries(d.fields)){
          const v=row[field];
          const ok=type==='bool'?typeof v==='boolean':type==='THB'||type==='PROJECT'?v===type:type==='precision'?Number.isInteger(v)&&v>=0&&v<=6:type==='int32'?Number.isInteger(v)&&v>=0&&v<=2147483647:type==='date'?day(v):type==='d2'||type==='d4'?decimal(v,Number(type[1])):typeof type==='number'&&(type<0&&v===null||safe(v,Math.abs(type)));
          const codeOk=!field.endsWith('Code')||type==='THB'||v===null||typeof v==='string'&&/^[A-Z0-9][A-Z0-9._-]*$/.test(v);
          if(!ok||!codeOk){fail(side,kind,i+1,'INVALID_FIELD',field);valid=false;}
        }
        if(typeof row.companyCode!=='string'||!/^SYN_[A-Z0-9_]+$/.test(row.companyCode)){fail(side,kind,i+1,'SYNTHETIC_COMPANY_REQUIRED','companyCode');valid=false;}
        if(!valid)continue;
        const key=token(d,row);
        if(tables[kind].has(key)){fail(side,kind,i+1,'DUPLICATE_KEY');continue;}
        tables[kind].set(key,{row,index:i+1});
      }
    }
    return tables;
  }
  const a=index(source,'source'),b=index(target,'target');
  const counts=Object.fromEntries(kinds.map(k=>[k,{source:a[k].size,target:b[k].size,new:0,unchanged:0,conflict:0,targetOnly:0}]));
  for(const kind of kinds){
    for(const [key,item] of a[kind]){
      const existing=b[kind].get(key);
      if(!existing&&kind==='status'){counts[kind].conflict++;fail('source',kind,item.index,'LOOKUP_ONLY_REFERENCE_MISSING');}
      else if(!existing)counts[kind].new++;
      else if(canonical(definitions[kind],item.row)===canonical(definitions[kind],existing.row))counts[kind].unchanged++;
      else {counts[kind].conflict++;fail('source',kind,item.index,'EXISTING_RECORD_DIFFERS');}
    }
    for(const key of b[kind].keys())if(!a[kind].has(key))counts[kind].targetOnly++;
  }
  // Lookup-only status must come from the target. Existing rows always win;
  // a conflicting source row never becomes the effective dependency.
  const effective=Object.fromEntries(kinds.map(k=>[k,k==='status'?new Map(b[k]):new Map([...a[k],...b[k]])]));
  // Check target independently, then validate the complete proposed set,
  // including target-only rows that can conflict with a new source row.
  for(const [side,tables,own] of [['target',b,b],['source',effective,a]]){
    const find=(kind,values)=>tables[kind].get(JSON.stringify(values))?.row;
    const active=(kind,values)=>find(kind,values)?.isActive===true;
    for(const kind of kinds.filter(k=>k!=='company')){
      for(const {row,index} of own[kind].values()){
        const c=row.companyCode,p=row.projectCode;
        const reject=(code,field)=>fail(side,kind,index,code,field);
        if(!active('company',[c]))reject('COMPANY_REFERENCE_NOT_ACTIVE');
        if(kind==='material'&&!active('uom',[c,row.defaultUomCode]))reject('UOM_REFERENCE_NOT_ACTIVE');
        if(kind==='project'){
          if(!active('customer',[c,row.customerCode]))reject('CUSTOMER_REFERENCE_NOT_ACTIVE');
          if(!active('status',[c,'PROJECT',row.statusCode]))reject('STATUS_REFERENCE_NOT_ACTIVE');
          if(row.plannedStartDate>row.plannedCompletionDate)reject('PROJECT_DATE_ORDER');
        }
        if(kind==='warehouse'&&(row.isSiteWarehouse!==(p!==null)))reject('WAREHOUSE_SCOPE_MISMATCH');
        if(p!==undefined&&p!==null&&kind!=='project'&&!active('project',[c,p]))reject('PROJECT_REFERENCE_NOT_ACTIVE');
        if(kind==='wbs'&&row.parentWbsCode!==null&&!active('wbs',[c,p,row.parentWbsCode]))reject('WBS_PARENT_NOT_ACTIVE');
        if(kind==='boqSection'||kind==='boqItem'){
          if(!find('boq',[c,p]))reject('BOQ_REFERENCE_MISSING');
        }
        if(kind==='boqItem'){
          if(!active('boqSection',[c,p,row.sectionCode]))reject('BOQ_SECTION_NOT_ACTIVE');
          if(!active('wbs',[c,p,row.wbsCode]))reject('WBS_REFERENCE_NOT_ACTIVE');
          if(!active('costCode',[c,row.costCode]))reject('COST_CODE_REFERENCE_NOT_ACTIVE');
          const quantity=scaled(row.quantity,4);
          // BR-V03 / BUD-002: canonical BOQ quantity must be positive.
          // A zero rate remains valid; zero quantity is not a valid deferred row.
          if(quantity===0n)reject('BOQ_QUANTITY_NOT_POSITIVE','quantity');
          const u=find('uom',[c,row.uomCode]);
          if(!u?.isActive)reject('UOM_REFERENCE_NOT_ACTIVE');
          // Master UOM supports 0–6 places; persisted BOQ quantity stays Decimal(18,4).
          else if(quantity%10n**BigInt(4-Math.min(4,u.decimalPlaces))!==0n)reject('BOQ_QUANTITY_PRECISION');
          // Conservative Decimal(20,4) capacity hold; do not calculate or
          // round the persisted amount, which remains the canonical service's job.
          if(quantity*scaled(row.rate,4)>=10n**24n-5000n)reject('BOQ_AMOUNT_CAPACITY_HOLD');
        }
      }
    }
    const sites=new Map();
    for(const {row} of tables.warehouse.values()){
      if(row.isActive&&row.isSiteWarehouse){const k=JSON.stringify([row.companyCode,row.projectCode]);sites.set(k,(sites.get(k)??0)+1);}
    }
    for(const [k,{row,index}] of tables.project){
      if(row.isActive&&(sites.get(k)??0)!==1)fail(side,'project',own.project.get(k)?.index??0,'SITE_WAREHOUSE_COUNT');
    }
    // Iterative traversal avoids recursive depth and quadratic cycle walks.
    const done=new Set();
    for(const [k,{row}] of tables.wbs){
      const visited=new Set();let cur=k;
      while(cur!==null&&!done.has(cur)){
        if(visited.has(cur)){fail(side,'wbs',own.wbs.get(k)?.index??0,'WBS_CYCLE');break;}
        visited.add(cur);const node=tables.wbs.get(cur)?.row;
        cur=node?.parentWbsCode?JSON.stringify([node.companyCode,node.projectCode,node.parentWbsCode]):null;
      }
      for(const v of visited)done.add(v);
    }
  }
  // Source status rows are declarations only; not authorized status creation.
  // No raw identifiers, commercial amounts, or actual import payload in output.
  return {status:issues.length?'HOLD':'SYNTHETIC_INSERT_PLAN_ONLY',counts,issues,writeCount:0,actualImport:false,productionAuthorized:false};
}

// CSV table bundles use exact mapped field names. Input remains synthetic,
// and the existing planner controls every business and dependency decision.
export function planMasterCsvIntake(source,target){
  const issues=[];
  const sourceSnapshot=parseCsvBundle(source,'source',issues);
  const targetSnapshot=parseCsvBundle(target,'target',issues);
  return issues.length?csvHold(issues):planMasterIntake(sourceSnapshot,targetSnapshot);
}

export function planMasterCsvAgainstSnapshot(source,target,companyCode){
  const issues=[];
  if(typeof companyCode!=='string'||!/^SYN_[A-Z0-9_]{1,46}$/u.test(companyCode))return csvHold([{side:'input',kind:'snapshot',row:0,code:'INTAKE_SCOPE_INVALID'}]);
  const snapshot=parseCsvBundle(source,'source',issues);
  if(issues.length)return csvHold(issues);
  // A scoped readback must not accidentally certify a foreign target-only
  // row, even when every source table is empty and no pin mode was requested.
  // Leave malformed row/table reporting to the canonical planner.
  for(const [side,view] of [['source',snapshot],['target',target]]){
    if(!shape(view,kinds))continue;
    for(const kind of kinds){
      const rows=view[kind];if(!Array.isArray(rows)||rows.length>maxRows)continue;
      for(const [index,row] of rows.entries()){
        if(!shape(row,Object.keys(definitions[kind].fields)))continue;
        if(row.companyCode!==companyCode)issues.push({side,kind,row:index+1,code:side==='source'?'SOURCE_COMPANY_MISMATCH':'TARGET_COMPANY_MISMATCH'});
      }
    }
  }
  return issues.length?csvHold(issues):planMasterIntake(snapshot,target);
}

// In-memory rehearsal only. No database adapter, actual import or CLI snapshot output.
export function rehearseMappedMasterBatch({companyCode,source,target,receipt,expectedPlanFingerprint}){
  const issues=[];
  const rawSourceFingerprint=shape(source,kinds)?masterSourceFingerprint(companyCode,source):null;
  if(!rawSourceFingerprint)return csvHold([{side:'source',kind:'snapshot',row:0,code:'MASTER_SOURCE_FINGERPRINT_INVALID'}]);
  const parsed=parseCsvBundle(source,'source',issues);
  if(issues.length)return csvHold(issues);
  const args={companyCode,source:parsed,target,rawSourceFingerprint};
  return receipt===undefined&&expectedPlanFingerprint===undefined
    ?prepareSyntheticMasterBatch(args,planMasterIntake)
    :rehearseSyntheticMasterBatch({...args,receipt,expectedPlanFingerprint},planMasterIntake);
}

// Transaction projection uses fixed-scale decimals to match persisted numeric
// values, not database text formatting. The original source CSV remains pinned.
export function rehearsePersistedMasterBatch({companyCode,source,target,receipt,expectedPlanFingerprint}){
  const issues=[];
  const rawSourceFingerprint=shape(source,kinds)?masterSourceFingerprint(companyCode,source):null;
  if(!rawSourceFingerprint)return csvHold([{side:'source',kind:'snapshot',row:0,code:'MASTER_SOURCE_FINGERPRINT_INVALID'}]);
  const parsed=parseCsvBundle(source,'source',issues);
  if(issues.length)return csvHold(issues);
  const checked=planMasterIntake(parsed,target);
  if(checked.status!=='SYNTHETIC_INSERT_PLAN_ONLY')return checked;
  const normalize=snapshot=>Object.fromEntries(kinds.map(kind=>[kind,snapshot[kind].map(row=>{
    const copy={...row};
    for(const [field,type] of Object.entries(definitions[kind].fields)){
      if(type!=='d2'&&type!=='d4')continue;
      const [whole,fraction='']=row[field].split('.');
      copy[field]=whole+'.'+fraction.padEnd(Number(type[1]),'0');
    }
    return copy;
  })]));
  const args={companyCode,source:normalize(parsed),target:normalize(target),rawSourceFingerprint};
  if(receipt===undefined&&expectedPlanFingerprint===undefined){
    const prepared=prepareSyntheticMasterBatch(args,planMasterIntake);
    return prepared.status==='SYNTHETIC_BATCH_PREPARED'?{...prepared,snapshotMode:'PERSISTED_DECIMAL_V1'}:prepared;
  }
  if(receipt?.snapshotMode!=='PERSISTED_DECIMAL_V1')return csvHold([{side:'input',kind:'snapshot',row:0,code:'PERSISTED_SNAPSHOT_MODE_REQUIRED'}]);
  return rehearseSyntheticMasterBatch({...args,receipt,expectedPlanFingerprint},planMasterIntake);
}

function parseCsvBundle(bundle,side,issues){
  if(!shape(bundle,kinds)){
    issues.push({side,kind:'snapshot',row:0,code:'CSV_BUNDLE_SHAPE'});
    return;
  }
  const snapshot={};
  for(const kind of kinds){
    const result=readMappedCsv(bundle[kind],definitions[kind].fields);
    if(result.issue)issues.push({side,kind,...result.issue});
    else snapshot[kind]=result.rows;
  }
  return snapshot;
}

function csvHold(issues){
  return {status:'HOLD',counts:{},issues,writeCount:0,actualImport:false,productionAuthorized:false};
}

function readMappedCsv(value,fields){
  const fail=(code,row=0)=>({issue:{row,code}});
  if(typeof value!=='string'||Buffer.byteLength(value,'utf8')>8*1024*1024)return fail('CSV_TYPE_OR_SIZE');
  const text=value.replace(/^\uFEFF/u,'');
  const keys=Object.keys(fields);
  const rows=[];
  let line=[],cell='',state='start',header;
  const finishCell=()=>{line.push(cell);cell='';state='start';};
  const finishLine=()=>{
    finishCell();
    if(!header){
      if(line.length!==keys.length||new Set(line).size!==keys.length||line.some(key=>!Object.hasOwn(fields,key)))return 'CSV_HEADER';
      header=line;
    }else{
      if(rows.length===maxRows)return 'CSV_ROW_LIMIT';
      if(line.length!==header.length)return 'CSV_ROW_WIDTH';
      rows.push(Object.fromEntries(header.map((key,index)=>[key,csvValue(line[index],fields[key])])));
    }
    line=[];
    return null;
  };
  const row=()=>header?rows.length+1:0;
  for(let index=0;index<text.length;index++){
    const char=text[index];
    if(state==='quoted'){
      if(char==='\n'||char==='\r')return fail('CSV_SYNTAX',row());
      if(char!=='"')cell+=char;
      else if(text[index+1]==='"'){cell+='"';index++;}
      else state='closed';
    }else if(char===','){
      finishCell();
    }else if(char==='\n'||char==='\r'&&text[index+1]==='\n'){
      const indexOfRow=row(),error=finishLine();
      if(error)return fail(error,indexOfRow);
      if(char==='\r')index++;
    }else if(char==='"'&&state==='start'){
      state='quoted';
    }else if(char==='"'||char==='\r'||state==='closed'){
      return fail('CSV_SYNTAX',row());
    }else{
      state='unquoted';cell+=char;
    }
  }
  if(state==='quoted')return fail('CSV_SYNTAX',row());
  if(line.length||state!=='start'){
    const indexOfRow=row(),error=finishLine();
    if(error)return fail(error,indexOfRow);
  }
  return header?{rows}:fail('CSV_HEADER');
}

function csvValue(value,type){
  if(typeof type==='number'&&type<0&&value==='')return null;
  if(type==='bool'&&(value==='true'||value==='false'))return value==='true';
  if((type==='precision'||type==='int32')&&/^(0|[1-9][0-9]{0,9})$/u.test(value))return Number(value);
  return value;
}

export async function readIntakeJson(stream){
  const chunks=[];
  let bytes=0;
  for await(const chunk of stream){
    bytes+=chunk.length;
    if(bytes>32*1024*1024)throw Error('INTAKE_INPUT_SIZE');
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  // The command accepts a single UTF-8 JSON envelope on stdin. It has no
  // credentials, connector or target path and writes its plan to stdout.
  let result;
  try{
    if(process.argv.length!==2)throw Error();
    const payload=await readIntakeJson(process.stdin);
    if(!shape(payload,['source','target']))throw Error();
    result=planMasterCsvIntake(payload.source,payload.target);
  }catch{
    result=csvHold([{side:'input',kind:'snapshot',row:0,code:'CSV_ENVELOPE_INVALID'}]);
  }
  console.log(JSON.stringify(result));
  if(result.status==='HOLD')process.exitCode=1;
}
