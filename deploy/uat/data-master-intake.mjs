// DATA01–02: synthetic mapped master intake, source/target differential planning.
// This does not replace PB7 CSV parsing or GL09 attestation.
export function planMasterIntake(source,target){
  // Operates only on explicitly mapped synthetic snapshots. No I/O, UUID
  // resolution, live services, stock creation or update/overwrite authority.
  const definitions={
    company:{key:['companyCode'],fields:{companyCode:50,companyName:200,baseCurrencyCode:'THB',isActive:'bool'}},
    uom:{key:['companyCode','uomCode'],fields:{companyCode:50,uomCode:30,uomName:100,decimalPlaces:'precision',isActive:'bool'}},
    supplier:{key:['companyCode','supplierCode'],fields:{companyCode:50,supplierCode:50,supplierName:200,shortName:-100,isActive:'bool'}},
    employee:{key:['companyCode','employeeCode'],fields:{companyCode:50,employeeCode:50,employeeName:200,jobTitle:-150,isActive:'bool'}},
    material:{key:['companyCode','materialCode'],fields:{companyCode:50,materialCode:80,materialName:200,description:-10000,defaultUomCode:30,materialCategory:-150,isActive:'bool'}},
    documentType:{key:['companyCode','documentTypeCode'],fields:{companyCode:50,documentTypeCode:80,documentTypeName:150,isActive:'bool'}}
  };
  const kinds=Object.keys(definitions),issues=[];
  const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
  const safe=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max&&v.trim()===v&&v.normalize('NFC')===v&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\uD800-\uDFFF]/u.test(v)&&!/^[=+\-@\uFEFF]/u.test(v);
  const token=(d,row)=>JSON.stringify(d.key.map(k=>row[k]));
  const canonical=(d,row)=>JSON.stringify(Object.keys(d.fields).map(k=>row[k]));
  const fail=(side,kind,row,code,field)=>issues.push({side,kind,row,code,...(field?{field}:{})});
  function index(snapshot,side){
    const tables=Object.fromEntries(kinds.map(k=>[k,new Map()]));
    if(!plain(snapshot)||Object.keys(snapshot).length!==kinds.length||kinds.some(k=>!Object.hasOwn(snapshot,k))){
      fail(side,'snapshot',0,'SNAPSHOT_SHAPE');return tables;
    }
    for(const kind of kinds){
      const rows=snapshot[kind],d=definitions[kind];
      if(!Array.isArray(rows)||rows.length>5000){fail(side,kind,0,'ROW_LIMIT_OR_SHAPE');continue;}
      for(const [i,row] of rows.entries()){
        if(!plain(row)||Object.keys(row).length!==Object.keys(d.fields).length||Object.keys(d.fields).some(k=>!Object.hasOwn(row,k))){
          fail(side,kind,i+1,'ROW_SHAPE');continue;
        }
        let valid=true;
        for(const [field,type] of Object.entries(d.fields)){
          const v=row[field];
          const ok=type==='bool'?typeof v==='boolean':type==='THB'?v==='THB':type==='precision'?Number.isInteger(v)&&v>=0&&v<=4:typeof type==='number'&&(type<0&&v===null||safe(v,Math.abs(type)));
          if(!ok){fail(side,kind,i+1,'INVALID_FIELD',field);valid=false;}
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
      if(!existing)counts[kind].new++;
      else if(canonical(definitions[kind],item.row)===canonical(definitions[kind],existing.row))counts[kind].unchanged++;
      else {counts[kind].conflict++;fail('source',kind,item.index,'EXISTING_RECORD_DIFFERS');}
    }
    for(const key of b[kind].keys())if(!a[kind].has(key))counts[kind].targetOnly++;
  }
  // Both source and target must be internally coherent. A source dependency
  // can be supplied by the target, never by another Company or inactive row.
  for(const [side,tables] of [['source',a],['target',b]]){
    const find=(kind,values)=>tables[kind].get(JSON.stringify(values))??(side==='source'?b[kind].get(JSON.stringify(values)):undefined);
    for(const kind of kinds.filter(k=>k!=='company')){
      for(const {row,index} of tables[kind].values()){
        if(!find('company',[row.companyCode])?.row.isActive)fail(side,kind,index,'COMPANY_REFERENCE_NOT_ACTIVE');
        if(kind==='material'&&!find('uom',[row.companyCode,row.defaultUomCode])?.row.isActive)fail(side,kind,index,'UOM_REFERENCE_NOT_ACTIVE');
      }
    }
  }
  // No raw codes/names/values, no action IDs or record payloads in the receipt.
  return {status:issues.length?'HOLD':'SYNTHETIC_INSERT_PLAN_ONLY',counts,issues,writeCount:0,actualImport:false,productionAuthorized:false};
}
