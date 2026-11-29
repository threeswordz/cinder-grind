// PB7 offline synthetic dry-run only; no network, database, app or grant access.
import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const expected=[["BEN01","ben"],["BEN02","ben"],["BEN03","ben"],["BEN04","ben"],["BEN-BASE-01","ben"],["BEN-BASE-02","ben"],["BEN-BASE-03","ben"],["BEN-BASE-04","ben"],["BEN-BASE-05","ben"],["BEN-BASE-06","ben"],["BEN-BASE-07","ben"],["BEN-HR-01","ben"],["NANCY-01","nancy"],["NANCY-02","nancy"],["NANCY-03","nancy"],["NANCY-04","nancy"],["NANCY-05","nancy"],["NANCY-06","nancy"],["NANCY-07","nancy"],["NANCY-08","nancy"],["NANCY-09","nancy"],["NANCY-10","nancy"],["NANCY-11","nancy"],["NANCY-12","nancy"],["PM01","khaimook"],["PM02","khaimook"],["PM03","khaimook"],["PM04","khaimook"],["PM05","khaimook"],["PM06","khaimook"],["PM07","khaimook"],["PM08","khaimook"],["PM09","khaimook"],["PM10","khaimook"],["PM11","khaimook"],["PM12","khaimook"],["PM13","khaimook"],["PM14","khaimook"],["PM15","khaimook"],["PM16","khaimook"],["PM-HR-01","khaimook"],["PM-CASH-01","khaimook"],["PUR01","jai"],["PUR03","jai"],["PUR04","jai"],["PUR05","jai"],["PUR06","jai"],["PUR07","jai"],["PUR08","jai"],["PUR09","jai"],["PUR10","jai"],["PUR12","jai"],["PUR13","jai"],["PUR14","jai"],["PUR15","jai"],["JAI-ASSET-01","jai"],["JAI-SCOPE-01","jai"],["SS01","store"],["SS02","store"],["SS03","store"],["SS04","store"],["SS05","store"],["SS06","store"],["SS07","store"],["SS08","store"],["SS09","store"],["SS10","store"],["SS11","store"],["SS12","store"],["SS13","store"],["SS14","store"],["SS15","store"],["SS16","store"],["SS17","store"],["SS18","store"],["SS-PLAN-01","store"],["SS-HR-01","store"],["SS-HR-02","store"],["FM01","foreman"],["FM02","foreman"],["FM03","foreman"],["FM04","foreman"],["FM05","foreman"],["FM-HR-01","foreman"],["ACC01","porn"],["ACC02","porn"],["ACC03","porn"],["ACC04","porn"],["ACC05","porn"],["ACC06","porn"],["ACC07","porn"],["ACC08","porn"],["ACC09","porn"],["ACC10","porn"],["ACC11","porn"],["ACC12","porn"],["ACC13","porn"],["ACC14","porn"],["ACC15","porn"],["ACC16","porn"],["ACC17","porn"],["PORN-SUB-01","porn"],["PORN-BOQ-01","porn"],["PORN-HR-01","porn"],["KOH-01","koh"],["KOH-02","koh"],["KOH-03","koh"],["KOH-04","koh"],["KOH-05","koh"],["KOH-06","koh"],["KOH-07","koh"],["KOH-08","koh"]];
const schema={
  "company.csv": {
    "key": [
      "companyCode"
    ],
    "fields": {
      "companyCode": "s50",
      "companyName": "s200",
      "baseCurrencyCode": "currency",
      "isActive": "bool"
    }
  },
  "customer.csv": {
    "key": [
      "companyCode",
      "customerCode"
    ],
    "fields": {
      "companyCode": "s50",
      "customerCode": "s50",
      "customerName": "s200",
      "isActive": "bool"
    }
  },
  "status-reference.csv": {
    "key": [
      "companyCode",
      "entityType",
      "statusCode"
    ],
    "fields": {
      "companyCode": "s50",
      "entityType": "s100",
      "statusCode": "s80"
    }
  },
  "project.csv": {
    "key": [
      "companyCode",
      "projectCode"
    ],
    "fields": {
      "companyCode": "s50",
      "projectCode": "s50",
      "projectName": "s200",
      "customerCode": "s50",
      "statusCode": "s80",
      "contractValue": "d18,2",
      "contractCurrencyCode": "currency",
      "plannedStartDate": "date",
      "plannedCompletionDate": "date",
      "location": "?s500",
      "description": "?s10000",
      "isActive": "bool"
    }
  },
  "warehouse.csv": {
    "key": [
      "companyCode",
      "warehouseCode"
    ],
    "fields": {
      "companyCode": "s50",
      "warehouseCode": "s80",
      "warehouseName": "s200",
      "projectCode": "?s50",
      "isSiteWarehouse": "bool",
      "location": "?s500",
      "isActive": "bool"
    }
  },
  "employee.csv": {
    "key": [
      "companyCode",
      "employeeCode"
    ],
    "fields": {
      "companyCode": "s50",
      "employeeCode": "s50",
      "employeeName": "s200",
      "jobTitle": "?s150",
      "isActive": "bool"
    }
  },
  "employment-staging.csv": {
    "key": [
      "companyCode",
      "employeeCode",
      "startDate"
    ],
    "fields": {
      "companyCode": "s50",
      "employeeCode": "s50",
      "payBasis": "s10",
      "employmentForm": "s20",
      "siteKind": "s10",
      "startDate": "date",
      "endDate": "?date",
      "projectCode": "?s50"
    }
  },
  "supplier.csv": {
    "key": [
      "companyCode",
      "supplierCode"
    ],
    "fields": {
      "companyCode": "s50",
      "supplierCode": "s50",
      "supplierName": "s200",
      "shortName": "?s100",
      "isActive": "bool"
    }
  },
  "wbs.csv": {
    "key": [
      "companyCode",
      "projectCode",
      "wbsCode"
    ],
    "fields": {
      "companyCode": "s50",
      "projectCode": "s50",
      "wbsCode": "s80",
      "wbsName": "s200",
      "parentWbsCode": "?s80"
    }
  },
  "cost-code.csv": {
    "key": [
      "companyCode",
      "costCode"
    ],
    "fields": {
      "companyCode": "s50",
      "costCode": "s80",
      "costName": "s200"
    }
  },
  "uom-reference.csv": {
    "key": [
      "companyCode",
      "uomCode"
    ],
    "fields": {
      "companyCode": "s50",
      "uomCode": "s30",
      "uomName": "s100",
      "decimalPlaces": "uomPrecision"
    }
  },
  "boq-header.csv": {
    "key": [
      "companyCode",
      "projectCode"
    ],
    "fields": {
      "companyCode": "s50",
      "projectCode": "s50",
      "boqName": "s200",
      "currencyCode": "currency"
    }
  },
  "boq-section.csv": {
    "key": [
      "companyCode",
      "projectCode",
      "sectionCode"
    ],
    "fields": {
      "companyCode": "s50",
      "projectCode": "s50",
      "sectionCode": "s80",
      "sectionName": "s200",
      "sortOrder": "int32"
    }
  },
  "boq-line.csv": {
    "key": [
      "companyCode",
      "projectCode",
      "itemCode"
    ],
    "fields": {
      "companyCode": "s50",
      "projectCode": "s50",
      "sectionCode": "s80",
      "itemCode": "s80",
      "description": "s500",
      "quantity": "d18,4",
      "uomCode": "s30",
      "rate": "d18,4",
      "wbsCode": "s80",
      "costCode": "s80",
      "sortOrder": "int32"
    }
  },
  "customer-boq-draft.csv": {
    "key": [
      "companyCode",
      "projectCode",
      "clientLineKey"
    ],
    "fields": {
      "companyCode": "s50",
      "projectCode": "s50",
      "sourceRevisionKey": "s80",
      "sourceLineKey": "s80",
      "clientLineKey": "s80",
      "description": "s500",
      "uomCode": "s30",
      "customerQuantity": "d18,4",
      "pricingMode": "manual",
      "manualRate": "d18,4",
      "sharePercent": "d7,4"
    }
  },
  "opening-balance-staging.csv": {
    "key": [
      "companyCode",
      "periodKey",
      "accountKey",
      "sourceReference"
    ],
    "fields": {
      "companyCode": "s50",
      "periodKey": "s80",
      "accountKey": "s80",
      "sourceReference": "s100",
      "debitSatang": "satang",
      "creditSatang": "satang"
    }
  },
  "synthetic-reference-keys.csv": {
    "key": [
      "companyCode",
      "projectCode",
      "kind",
      "key",
      "parentKey"
    ],
    "fields": {
      "companyCode": "s50",
      "projectCode": "?s50",
      "kind": "refKind",
      "key": "s80",
      "parentKey": "?s80"
    }
  },
  "uat-source-ids.csv": {
    "key": [
      "id"
    ],
    "fields": {
      "id": "s80",
      "role": "s80"
    }
  },
  "uat-mappings.csv": {
    "key": [
      "id"
    ],
    "fields": {
      "id": "s80",
      "role": "s80",
      "disposition": "s80",
      "prerequisite": "s2000",
      "expectedOutcome": "s2000",
      "actualResult": "notRun",
      "businessAcceptance": "notAccepted"
    }
  }
};
function parseCsv(s){
  if(typeof s!=="string")throw Error("MISSING_FILE");
  const rows=[];let row=[],field="",quoted=false,closed=false;
  function cell(){row.push(field);field="";closed=false}
  function line(){cell();rows.push(row);row=[]}
  for(let i=0;i<s.length;i++){let c=s[i];if(quoted){if(c==='"'){if(s[i+1]==='"'){field+='"';i++}else{quoted=false;closed=true}}else field+=c;continue}
    if(c===','){cell();continue}
    if(c==='\n'||c==='\r'){if(c==='\r'&&s[i+1]==='\n')i++;line();continue}
    if(closed)throw Error("CSV_AFTER_QUOTE");
    if(c==='"'){if(field!=="")throw Error("CSV_QUOTE");quoted=true;continue}
    field+=c;
  }
  if(quoted)throw Error("CSV_UNCLOSED_QUOTE");
  if(row.length||field!==""||closed)line();
  return rows;
}

function csv(rows){return rows.map(r=>r.map(x=>`"${String(x).replace(/"/g,'""')}"`).join(",")).join("\n")+"\n"}

function typeOk(v,t){
 if(t.startsWith("?"))return v===""||typeOk(v,t.slice(1));
 if(v===""||v.trim()!==v)return false;
 if(/^s\d+$/.test(t))return [...v].length<=Number(t.slice(1));
 if(t==="currency")return v==="THB";
 if(t==="bool")return v==="true"||v==="false";
 if(t==="manual")return v==="MANUAL";
 if(t==="notRun")return v==="NOT_RUN";
 if(t==="notAccepted")return v==="NOT_ACCEPTED";
 if(t==="refKind")return ["payBasis","employmentForm","siteKind","revision","sourceLine","period","account"].includes(v);
 if(t==="date"){if(!/^\d{4}-\d{2}-\d{2}$/.test(v)||v.startsWith("0000"))return false;const dt=new Date(v+"T00:00:00Z");return !Number.isNaN(dt.valueOf())&&dt.toISOString().slice(0,10)===v}
 if(["uomPrecision","int32","satang"].includes(t)){if(!/^(0|[1-9]\d*)$/.test(v)||v.length>18)return false;return BigInt(v)<=({uomPrecision:4n,int32:2147483647n,satang:999999999999999999n}[t])}
 if(t.startsWith("d")){const [p,s]=t.slice(1).split(",").map(Number);const a=v.match(/^(0|[1-9]\d*)(?:\.(\d+))?$/);return !!a&&a[1].length<=p-s&&(a[2]||"").length<=s}
 return false
}

function scaled(v,n){const [a,b=""]=v.split(".");return BigInt(a+b.padEnd(n,"0"))}

function key(values){return JSON.stringify(values)}

function validate(files){
 const errors=[],tables={},indexes={},counts={};
 const reject=(file,row,code,field="")=>errors.push({file,row,code,field});
 for(const f of Object.keys(files))if(!Object.hasOwn(schema,f))reject(f,0,"UNEXPECTED_FILE");
 for(const [f,s] of Object.entries(schema)){
   tables[f]=[];indexes[f]=new Map();counts[f]={sourceRows:0,validShapeRows:0};
   let a;try{a=parseCsv(files[f])}catch(e){reject(f,0,e.message);continue}
   const cols=Object.keys(s.fields);
   if(!a.length||key(a[0])!==key(cols)){reject(f,1,"HEADER_MISMATCH");continue}
   counts[f].sourceRows=a.length-1;
   if(a.length<2){reject(f,1,"EMPTY_FIXTURE");continue}
   for(let i=1;i<a.length;i++){
     const row=i+1;if(a[i].length!==cols.length){reject(f,row,"COLUMN_COUNT");continue}
     const o=Object.fromEntries(cols.map((c,j)=>[c,a[i][j]]));let bad=false;
     for(const [c,t] of Object.entries(s.fields)){
       const v=o[c];if(/^[\s\uFEFF]*[=+\-@]|[\u0000-\u001f\u007f]/u.test(v)){reject(f,row,"UNSAFE_CELL",c);bad=true;continue}
       if(!typeOk(v,t)){reject(f,row,"INVALID_FIELD",c);bad=true}
     }
     if(Object.hasOwn(o,"companyCode")&&!/^SYN_[A-Z0-9_]+$/.test(o.companyCode)){reject(f,row,"NON_SYNTHETIC_COMPANY","companyCode");bad=true}
     if(bad)continue;
     const k=key(s.key.map(c=>o[c]));if(indexes[f].has(k)){reject(f,row,"DUPLICATE_KEY");continue}
     const entry={...o,row};indexes[f].set(k,entry);tables[f].push(entry);counts[f].validShapeRows++;
   }
 }
 const lookup=(f,...v)=>indexes[f].get(key(v));
 function ref(f,o,target,values,field){const t=lookup(target,...values);if(!t){reject(f,o.row,"UNKNOWN_OR_FOREIGN_REFERENCE",field);return null}if(t.isActive==="false"){reject(f,o.row,"INACTIVE_REFERENCE",field);return null}return t}
 const refKey=(f,o,project,kind,k,parent="")=>ref(f,o,"synthetic-reference-keys.csv",[o.companyCode,project,kind,k,parent],kind);
 for(const [f,rows] of Object.entries(tables))for(const o of rows){
    const c=o.companyCode,p=o.projectCode;
    if(c&&f!=="company.csv")ref(f,o,"company.csv",[c],"companyCode");
    if(p&&f!=="project.csv")ref(f,o,"project.csv",[c,p],"projectCode");
    switch(f){
      case "project.csv":ref(f,o,"customer.csv",[c,o.customerCode],"customerCode");ref(f,o,"status-reference.csv",[c,"PROJECT",o.statusCode],"statusCode");if(o.plannedStartDate>o.plannedCompletionDate)reject(f,o.row,"DATE_ORDER");break;
      case "warehouse.csv":if((o.isSiteWarehouse==="true")!==!!p)reject(f,o.row,"WAREHOUSE_PROJECT_SCOPE");break;
      case "employment-staging.csv":ref(f,o,"employee.csv",[c,o.employeeCode],"employeeCode");for(const k of ["payBasis","employmentForm","siteKind"])refKey(f,o,"",k,o[k]);if(o.endDate&&o.startDate>o.endDate)reject(f,o.row,"DATE_ORDER");break;
      case "wbs.csv":{if(o.parentWbsCode)ref(f,o,"wbs.csv",[c,p,o.parentWbsCode],"parentWbsCode");let seen=new Set([o.wbsCode]),n=o.parentWbsCode;while(n){if(seen.has(n)){reject(f,o.row,"WBS_CYCLE");break}seen.add(n);n=lookup(f,c,p,n)?.parentWbsCode||""}break}
      case "boq-section.csv":ref(f,o,"boq-header.csv",[c,p],"projectCode");break;
      case "boq-line.csv":{ref(f,o,"boq-header.csv",[c,p],"projectCode");ref(f,o,"boq-section.csv",[c,p,o.sectionCode],"sectionCode");ref(f,o,"wbs.csv",[c,p,o.wbsCode],"wbsCode");ref(f,o,"cost-code.csv",[c,o.costCode],"costCode");const u=ref(f,o,"uom-reference.csv",[c,o.uomCode],"uomCode");if(u&&scaled(o.quantity,4)%10n**BigInt(4-Number(u.decimalPlaces))!==0n)reject(f,o.row,"UOM_PRECISION","quantity");break}
      case "customer-boq-draft.csv":{ref(f,o,"boq-header.csv",[c,p],"projectCode");refKey(f,o,p,"revision",o.sourceRevisionKey);refKey(f,o,p,"sourceLine",o.sourceLineKey,o.sourceRevisionKey);const u=ref(f,o,"uom-reference.csv",[c,o.uomCode],"uomCode");if(u&&scaled(o.customerQuantity,4)%10n**BigInt(4-Number(u.decimalPlaces))!==0n)reject(f,o.row,"UOM_PRECISION","customerQuantity");if(scaled(o.sharePercent,4)>1000000n||scaled(o.sharePercent,4)===0n)reject(f,o.row,"SHARE_RANGE","sharePercent");break}
      case "opening-balance-staging.csv":refKey(f,o,"","period",o.periodKey);refKey(f,o,"","account",o.accountKey);if((BigInt(o.debitSatang)>0n)===(BigInt(o.creditSatang)>0n))reject(f,o.row,"ONE_SIDED_ENTRY");break;
      case "synthetic-reference-keys.csv":if(!o.key.startsWith("SYN_"))reject(f,o.row,"NON_SYNTHETIC_REFERENCE","key");if(["revision","sourceLine"].includes(o.kind)!==!!p)reject(f,o.row,"REFERENCE_SCOPE");if((o.kind==="sourceLine")!==!!o.parentKey)reject(f,o.row,"REFERENCE_PARENT");if(o.kind==="sourceLine")refKey(f,o,p,"revision",o.parentKey);break;
    }
 }
 for(const p of tables["project.csv"]){if(p.isActive==="true"&&tables["warehouse.csv"].filter(x=>x.companyCode===p.companyCode&&x.projectCode===p.projectCode&&x.isSiteWarehouse==="true"&&x.isActive==="true").length!==1)reject("project.csv",p.row,"SITE_WAREHOUSE_COUNT")}
 const sums=new Map();
 for(const o of tables["opening-balance-staging.csv"]){const k=key([o.companyCode,o.periodKey,o.sourceReference]);const v=sums.get(k)||[0n,0n];v[0]+=BigInt(o.debitSatang);v[1]+=BigInt(o.creditSatang);sums.set(k,v)}
 for(const [a,b] of sums.values())if(a!==b)reject("opening-balance-staging.csv",0,"UNBALANCED_BATCH");
 for(const f of ["uat-source-ids.csv","uat-mappings.csv"]){
   const rows=tables[f],actual=new Map(rows.map(o=>[o.id,o.role]));
   if(rows.length!==112||actual.size!==112||expected.some(([id,role])=>actual.get(id)!==role))reject(f,0,"UAT_ID_ROLE_SET_MISMATCH");
 }
 const costSatang=tables["boq-line.csv"].reduce((s,o)=>s+(scaled(o.quantity,4)*scaled(o.rate,4)+500000n)/1000000n,0n);
 const clientSatang=tables["customer-boq-draft.csv"].reduce((s,o)=>s+(scaled(o.customerQuantity,4)*scaled(o.manualRate,4)+500000n)/1000000n,0n);
 // Report per-company and per-project exact totals only on a clean synthetic set; never a posting.
 const aggregate={};
 function add(o,field,n){const k=key([o.companyCode,o.projectCode||""]);if(!aggregate[k])aggregate[k]={};aggregate[k][field]=(aggregate[k][field]||0n)+n}
 for(const o of tables["boq-line.csv"])add(o,"costSatang",(scaled(o.quantity,4)*scaled(o.rate,4)+500000n)/1000000n);
 for(const o of tables["customer-boq-draft.csv"])add(o,"clientSatang",(scaled(o.customerQuantity,4)*scaled(o.manualRate,4)+500000n)/1000000n);
 for(const o of tables["opening-balance-staging.csv"]){add(o,"debitSatang",BigInt(o.debitSatang));add(o,"creditSatang",BigInt(o.creditSatang))}
 const manifest=Object.entries(counts).map(([file,c])=>{const rs=new Set(errors.filter(e=>e.file===file&&e.row>=2).map(e=>e.row));return {file,...c,rejectedRows:rs.size,duplicateRejects:errors.filter(e=>e.file===file&&e.code==="DUPLICATE_KEY").length}});
 return {status:errors.length?"REJECTED":"SYNTHETIC_DRY_RUN_PASS",importedRows:0,uatAccepted:0,mappedIds:tables["uat-mappings.csv"].length,manifest,errors,totals:errors.length?null:{costSatang:String(costSatang),clientSatang:String(clientSatang),debitSatang:String(tables["opening-balance-staging.csv"].reduce((n,o)=>n+BigInt(o.debitSatang),0n)),creditSatang:String(tables["opening-balance-staging.csv"].reduce((n,o)=>n+BigInt(o.creditSatang),0n)),scoped:Object.fromEntries(Object.entries(aggregate).map(([k,v])=>[k,Object.fromEntries(Object.entries(v).map(([a,b])=>[a,String(b)]))]))}}
}

function selfTest(files){
 const results=[];function check(name,fn){if(!fn())throw Error("FAIL "+name);results.push(name)}
 function change(f,col,value,row=1){const a=parseCsv(files[f]);a[row][a[0].indexOf(col)]=value;return {...files,[f]:csv(a)}}
 function append(f,row){const a=parseCsv(files[f]);return {...files,[f]:csv([...a,row||a[1]])}}
 function fail(name,mut,code){check(name,()=>{const res=validate(mut);return res.status==="REJECTED"&&res.importedRows===0&&res.uatAccepted===0&&res.totals===null&&res.errors.some(e=>e.code===code)})}
 const a=validate(files);check("clean synthetic fixture / 112 exact IDs / exact totals",()=>a.status==="SYNTHETIC_DRY_RUN_PASS"&&a.mappedIds===112&&a.importedRows===0&&a.uatAccepted===0&&a.totals.costSatang==="125000"&&a.totals.clientSatang==="150000"&&a.totals.debitSatang==="100000"&&a.totals.creditSatang==="100000");
 check("strict quoted CSV, comma, escaped quote and CRLF",()=>key(parseCsv('a,b\r\n"x,y","a""b"\r\n'))===key([["a","b"],["x,y",'a"b']]));
 fail("duplicate stable key",append("supplier.csv"),"DUPLICATE_KEY");
 fail("duplicate BOQ item",append("boq-line.csv"),"DUPLICATE_KEY");
 fail("foreign customer",change("customer.csv","companyCode","SYN_B"),"UNKNOWN_OR_FOREIGN_REFERENCE");
 fail("unknown project",change("warehouse.csv","projectCode","MISSING"),"UNKNOWN_OR_FOREIGN_REFERENCE");
 fail("inactive reference",change("customer.csv","isActive","false"),"INACTIVE_REFERENCE");
 fail("required blank",change("project.csv","customerCode",""),"INVALID_FIELD");
 fail("field overflow",change("employee.csv","employeeName","x".repeat(201)),"INVALID_FIELD");
 fail("excess scale",change("boq-line.csv","rate","12.50001"),"INVALID_FIELD");
 fail("decimal overflow",change("project.csv","contractValue","12345678901234567.00"),"INVALID_FIELD");
 fail("scientific notation",change("boq-line.csv","rate","1e2"),"INVALID_FIELD");
 fail("invalid leap date",change("project.csv","plannedStartDate","2027-02-29"),"INVALID_FIELD");
 fail("reversed project dates",change("project.csv","plannedStartDate","2027-04-01"),"DATE_ORDER");
 fail("formula equals",change("supplier.csv","supplierName","=1+1"),"UNSAFE_CELL");
 fail("formula whitespace prefix",change("supplier.csv","supplierName","  @SUM(1)"),"UNSAFE_CELL");
 fail("formula tab prefix",change("supplier.csv","supplierName","\t+1"),"UNSAFE_CELL");
 fail("formula negative prefix",change("supplier.csv","supplierName","-1"),"UNSAFE_CELL");
 fail("non-synthetic company",change("company.csv","companyCode","REAL"),"NON_SYNTHETIC_COMPANY");
 fail("malformed quotes",{...files,"supplier.csv":files["supplier.csv"]+'"'}, "CSV_UNCLOSED_QUOTE");
 fail("wrong header",{...files,"supplier.csv":files["supplier.csv"].replace("supplierCode","wrong")},"HEADER_MISMATCH");
 const missing={...files};delete missing["supplier.csv"];fail("missing file",missing,"MISSING_FILE");
 fail("extra file",{...files,"extra.csv":"a\nb\n"},"UNEXPECTED_FILE");
 fail("multiple site warehouses",append("warehouse.csv",["SYN_A","WH02","Synthetic Duplicate","P01","true","","true"]),"SITE_WAREHOUSE_COUNT");
 fail("central warehouse cannot be site",change("warehouse.csv","isSiteWarehouse","true",2),"WAREHOUSE_PROJECT_SCOPE");
 fail("WBS cycle",change("wbs.csv","parentWbsCode","W01"),"WBS_CYCLE");
 fail("unknown HR enum",change("employment-staging.csv","payBasis","SYN_OTHER"),"UNKNOWN_OR_FOREIGN_REFERENCE");
 fail("unknown client revision line",change("customer-boq-draft.csv","sourceLineKey","SYN_OTHER"),"UNKNOWN_OR_FOREIGN_REFERENCE");
 fail("UOM scale",change("boq-line.csv","quantity","100.0100"),"UOM_PRECISION");
 fail("source share >100",change("customer-boq-draft.csv","sharePercent","100.0001"),"SHARE_RANGE");
 fail("two-sided journal line",change("opening-balance-staging.csv","creditSatang","1"),"ONE_SIDED_ENTRY");
 fail("unbalanced opening batch",change("opening-balance-staging.csv","creditSatang","99999",2),"UNBALANCED_BATCH");
 const cut=parseCsv(files["uat-mappings.csv"]);cut.pop();fail("missing UAT ID",{...files,"uat-mappings.csv":csv(cut)},"UAT_ID_ROLE_SET_MISMATCH");
 fail("wrong UAT role",change("uat-mappings.csv","role","wrong"),"UAT_ID_ROLE_SET_MISMATCH");
 fail("duplicate UAT ID",append("uat-mappings.csv"),"DUPLICATE_KEY");
 fail("forged source ID",change("uat-source-ids.csv","id","FAKE"),"UAT_ID_ROLE_SET_MISMATCH");
 fail("auto technical pass prohibited",change("uat-mappings.csv","actualResult","PASS"),"INVALID_FIELD");
 fail("auto business acceptance prohibited",change("uat-mappings.csv","businessAcceptance","ACCEPTED"),"INVALID_FIELD");
 return {status:"PASS",passed:results.length,tests:results}
}
export {parseCsv,validate,selfTest};
if(process.argv[1] && fileURLToPath(import.meta.url)===process.argv[1]) {
 const dir=new URL('./fixtures/',import.meta.url); const files={};
 for(const f of readdirSync(dir))if(f.endsWith('.csv'))files[f]=readFileSync(new URL(f,dir),'utf8');
 const result=process.argv.includes('--self-test')?selfTest(files):validate(files);
 console.log(JSON.stringify(result,null,2)); if(result.status==='REJECTED')process.exitCode=1;
}
