import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {planMasterCsvAgainstSnapshot,planMasterCsvIntake,planMasterIntake} from './data-master-intake.mjs';
function cases(check){
 const empty=()=>({company:[],uom:[],supplier:[],employee:[],material:[],documentType:[],customer:[],status:[],project:[],warehouse:[],wbs:[],costCode:[],boq:[],boqSection:[],boqItem:[]});
 const fixture=()=>({...empty(),company:[{companyCode:'SYN_A',companyName:'Example',baseCurrencyCode:'THB',isActive:true}],uom:[{companyCode:'SYN_A',uomCode:'EA',uomName:'Each',decimalPlaces:0,isActive:true}],material:[{companyCode:'SYN_A',materialCode:'M1',materialName:'Sample',description:null,defaultUomCode:'EA',materialCategory:null,isActive:true}],documentType:[{companyCode:'SYN_A',documentTypeCode:'D1',documentTypeName:'Receipt',isActive:true}]});
 const project=()=>({...fixture(),customer:[{companyCode:'SYN_A',customerCode:'C1',customerName:'Customer',isActive:true}],status:[{companyCode:'SYN_A',entityType:'PROJECT',statusCode:'SYN_OPEN',isActive:true}],project:[{companyCode:'SYN_A',projectCode:'P1',projectName:'Site',customerCode:'C1',statusCode:'SYN_OPEN',contractValue:'1000.00',contractCurrencyCode:'THB',plannedStartDate:'2026-01-01',plannedCompletionDate:'2026-12-31',location:null,description:null,isActive:true}],warehouse:[{companyCode:'SYN_A',warehouseCode:'WH1',warehouseName:'Site store',projectCode:'P1',isSiteWarehouse:true,location:null,isActive:true}],wbs:[{companyCode:'SYN_A',projectCode:'P1',wbsCode:'W1',wbsName:'Work',parentWbsCode:null,isActive:true}],costCode:[{companyCode:'SYN_A',costCode:'COST1',costName:'Cost',isActive:true}],boq:[{companyCode:'SYN_A',projectCode:'P1',boqName:'Cost BOQ',currencyCode:'THB'}],boqSection:[{companyCode:'SYN_A',projectCode:'P1',sectionCode:'S1',sectionName:'Section',sortOrder:0,isActive:true}],boqItem:[{companyCode:'SYN_A',projectCode:'P1',sectionCode:'S1',itemCode:'I1',description:'Item',quantity:'10.0000',uomCode:'EA',rate:'12.5000',wbsCode:'W1',costCode:'COST1',sortOrder:0,isActive:true}]});
 const seed=()=>{const p=project();return {...empty(),company:p.company,status:p.status};};
 const code=(v,c)=>v.issues.some(x=>x.code===c);
 check('new synthetic master rows are classified, never written',()=>{const v=planMasterIntake(fixture(),empty());return v.status==='SYNTHETIC_INSERT_PLAN_ONLY'&&v.counts.material.new===1&&v.writeCount===0&&!v.actualImport;});
 check('exact existing rows unchanged',()=>{const v=planMasterIntake(fixture(),fixture());return v.issues.length===0&&v.counts.uom.unchanged===1&&v.counts.material.new===0;});
 check('changed existing record holds without leaking values',()=>{const a=fixture(),b=fixture();a.material[0].materialName='SECRET-VALUE';const v=planMasterIntake(a,b);return v.status==='HOLD'&&v.counts.material.conflict===1&&!JSON.stringify(v).includes('SECRET-VALUE');});
 check('duplicate source key holds',()=>{const a=fixture();a.material.push({...a.material[0]});return code(planMasterIntake(a,empty()),'DUPLICATE_KEY');});
 check('foreign Company UOM cannot satisfy source',()=>{const a=fixture();a.uom[0].companyCode='SYN_B';return code(planMasterIntake(a,empty()),'UOM_REFERENCE_NOT_ACTIVE');});
 check('inactive UOM holds',()=>{const a=fixture();a.uom[0].isActive=false;return code(planMasterIntake(a,empty()),'UOM_REFERENCE_NOT_ACTIVE');});
 check('already existing active reference usable',()=>{const a=fixture(),b=fixture();a.company=[];a.uom=[];b.material=[];return planMasterIntake(a,b).status==='SYNTHETIC_INSERT_PLAN_ONLY';});
 check('target-only rows do not imply deletion',()=>{const v=planMasterIntake(empty(),fixture());return v.status==='SYNTHETIC_INSERT_PLAN_ONLY'&&v.counts.material.targetOnly===1&&v.writeCount===0;});
 check('missing dataset and unknown data rejected',()=>{const a=fixture();delete a.uom;a.secret=[];return code(planMasterIntake(a,empty()),'SNAPSHOT_SHAPE');});
 check('real Company denied',()=>{const a=fixture();a.company[0].companyCode='MKE';return code(planMasterIntake(a,empty()),'SYNTHETIC_COMPANY_REQUIRED');});
 check('formula-like values blocked',()=>{const a=fixture();a.material[0].materialName='=1+1';return code(planMasterIntake(a,empty()),'INVALID_FIELD');});
 check('invalid UOM precision denied',()=>{const a=fixture();a.uom[0].decimalPlaces=7;return code(planMasterIntake(a,empty()),'INVALID_FIELD');});
 check('unmapped sensitive field denied',()=>{const a=fixture();a.employee=[{companyCode:'SYN_A',employeeCode:'E',employeeName:'Example',jobTitle:null,isActive:true,salary:'PRIVATE'}];const v=planMasterIntake(a,empty());return code(v,'ROW_SHAPE')&&!JSON.stringify(v).includes('PRIVATE');});
 check('valid Thai Unicode retained',()=>{const a=fixture();a.material[0].materialName='วัสดุ';return planMasterIntake(a,empty()).status==='SYNTHETIC_INSERT_PLAN_ONLY';});
 check('full Project warehouse WBS and BOQ synthetic set',()=>{const v=planMasterIntake(project(),seed());return v.status==='SYNTHETIC_INSERT_PLAN_ONLY'&&v.counts.boqItem.new===1&&v.counts.warehouse.new===1;});
 check('exact decimal equivalents do not conflict',()=>{const a=project(),b=project();a.project[0].contractValue='1000';a.boqItem[0].rate='12.5';const v=planMasterIntake(a,b);return v.status==='SYNTHETIC_INSERT_PLAN_ONLY'&&v.counts.boqItem.unchanged===1;});
 check('invalid date, reversed dates, wrong currency denied',()=>{const a=project();a.project[0].plannedStartDate='2026-02-30';const b=project();b.project[0].plannedStartDate='2027-01-01';const c=project();c.project[0].contractCurrencyCode='SGD';return code(planMasterIntake(a,seed()),'INVALID_FIELD')&&code(planMasterIntake(b,seed()),'PROJECT_DATE_ORDER')&&code(planMasterIntake(c,seed()),'INVALID_FIELD');});
 check('missing active customer or status cannot be guessed',()=>{const a=project(),b=seed();a.customer=[];b.status[0].isActive=false;const v=planMasterIntake(a,b);return code(v,'CUSTOMER_REFERENCE_NOT_ACTIVE')&&code(v,'STATUS_REFERENCE_NOT_ACTIVE');});
 check('second site warehouse conflicts even with target-only existing store',()=>{const a=empty(),b=project();a.warehouse=[{...b.warehouse[0],warehouseCode:'WH2'}];return code(planMasterIntake(a,b),'SITE_WAREHOUSE_COUNT');});
 check('active Project requires exactly one site warehouse',()=>{const a=project();a.warehouse=[];return code(planMasterIntake(a,seed()),'SITE_WAREHOUSE_COUNT');});
 check('central warehouse cannot carry a Project assignment',()=>{const a=project();a.warehouse[0].isSiteWarehouse=false;return code(planMasterIntake(a,seed()),'WAREHOUSE_SCOPE_MISMATCH');});
 check('WBS cycles and missing parents rejected',()=>{const a=project();a.wbs[0].parentWbsCode='W1';const b=project();b.wbs[0].parentWbsCode='W2';return code(planMasterIntake(a,seed()),'WBS_CYCLE')&&code(planMasterIntake(b,seed()),'WBS_PARENT_NOT_ACTIVE');});
 check('BOQ cannot reference unknown scoped section, WBS or cost code',()=>{const a=project();Object.assign(a.boqItem[0],{sectionCode:'S2',wbsCode:'W2',costCode:'COST2'});const v=planMasterIntake(a,seed());return ['BOQ_SECTION_NOT_ACTIVE','WBS_REFERENCE_NOT_ACTIVE','COST_CODE_REFERENCE_NOT_ACTIVE'].every(c=>code(v,c));});
 check('BOQ UOM precision and decimal scale checked exactly',()=>{const a=project();a.boqItem[0].quantity='10.0001';const b=project();b.boqItem[0].rate='1.00001';return code(planMasterIntake(a,seed()),'BOQ_QUANTITY_PRECISION')&&code(planMasterIntake(b,seed()),'INVALID_FIELD');});
 check('zero BOQ quantity is rejected on both source and target, including decimal-equivalent zeros',()=>{
  for(const quantity of ['0','0.0','0.0000']){
   const a=project();a.boqItem[0].quantity=quantity;
   for(const [side,result] of [['source',planMasterIntake(a,seed())],['target',planMasterIntake(empty(),a)]]){
    assert.equal(result.status,'HOLD');
    assert.deepEqual(result.issues.filter(issue=>issue.code==='BOQ_QUANTITY_NOT_POSITIVE'),[{side,kind:'boqItem',row:1,code:'BOQ_QUANTITY_NOT_POSITIVE',field:'quantity'}]);
    assert.equal(result.writeCount,0);assert.equal(result.actualImport,false);
   }
  }
  return true;
 });
 check('canonical five/six-place master UOM admits four-place BOQ quantities but never a fifth quantity decimal',()=>{
  for(const decimalPlaces of [5,6]){
   const a=project();a.uom[0].decimalPlaces=decimalPlaces;a.boqItem[0].quantity='1.2345';
   assert.equal(planMasterIntake(a,seed()).status,'SYNTHETIC_INSERT_PLAN_ONLY');
   assert.equal(planMasterIntake(empty(),a).status,'SYNTHETIC_INSERT_PLAN_ONLY');
   a.boqItem[0].quantity='1.23456';assert.equal(planMasterIntake(a,seed()).status,'HOLD');
  }
  return true;
 });
 check('smallest supported positive BOQ quantity and zero rate remain valid',()=>{
  const a=project();a.uom[0].decimalPlaces=4;a.boqItem[0].quantity='0.0001';a.boqItem[0].rate='0.0000';
  const v=planMasterIntake(a,seed());return v.status==='SYNTHETIC_INSERT_PLAN_ONLY'&&v.issues.length===0&&v.counts.boqItem.new===1&&v.writeCount===0;
 });
 check('noncanonical master code rejected rather than normalized',()=>{const a=fixture();a.material[0].materialCode='m1';return code(planMasterIntake(a,seed()),'INVALID_FIELD');});
 check('snapshot or row accessor not invoked',()=>{const a=fixture();let called=false;Object.defineProperty(a.material[0],'materialName',{get(){called=true;return 'x';},enumerable:true});return code(planMasterIntake(a,seed()),'ROW_SHAPE')&&!called;});
 check('source status declaration cannot create a lookup reference',()=>{const v=planMasterIntake(project(),empty());return v.status==='HOLD'&&v.counts.status.new===0&&code(v,'LOOKUP_ONLY_REFERENCE_MISSING')&&code(v,'STATUS_REFERENCE_NOT_ACTIVE');});
 check('conflicting source status cannot replace target lookup',()=>{const a=project(),b=seed();b.status[0].isActive=false;const v=planMasterIntake(a,b);return v.counts.status.conflict===1&&code(v,'STATUS_REFERENCE_NOT_ACTIVE');});
 check('conflicting active customer cannot revive inactive target customer',()=>{const a=project(),b=project();b.customer[0].isActive=false;const v=planMasterIntake(a,b);return v.counts.customer.conflict===1&&code(v,'CUSTOMER_REFERENCE_NOT_ACTIVE');});
 check('raw BOQ decimal capacity overflow holds without emitting amount',()=>{const a=project();a.boqItem[0].quantity='99999999999999.0000';a.boqItem[0].rate='99999999999999.0000';const v=planMasterIntake(a,seed());return code(v,'BOQ_AMOUNT_CAPACITY_HOLD')&&!JSON.stringify(v).includes('99999999999999');});

 const mapped={...project(),supplier:[{companyCode:'SYN_A',supplierCode:'SUP',supplierName:'Supplier',shortName:null,isActive:true}],
  employee:[{companyCode:'SYN_A',employeeCode:'E1',employeeName:'Employee',jobTitle:null,isActive:true}]};
 const csvCell=value=>'"'+String(value??'').replaceAll('"','""')+'"';
 function csvBundle(snapshot,reverse=false){
  return Object.fromEntries(Object.entries(mapped).map(([kind,examples])=>{
   const columns=Object.keys(examples[0]);
   if(reverse)columns.reverse();
   const records=[columns,...snapshot[kind].map(row=>columns.map(key=>row[key]))];
   return [kind,records.map(record=>record.map(csvCell).join(',')).join('\r\n')+'\r\n'];
  }));
 }
 check('mapped CSV accepts reordered headers, CRLF, BOM, quoted commas and Unicode with identical typed results',()=>{
  const source=project();source.material[0].materialName='วัสดุ, "ตัวอย่าง"';
  const csv=csvBundle(source,true);csv.material='\ufeff'+csv.material;
  assert.deepEqual(planMasterCsvIntake(csv,csvBundle(seed())),planMasterIntake(source,seed()));
  return true;
 });
 check('scoped reconciliation refuses foreign target rows even when source is empty',()=>{
  const other=fixture();for(const rows of Object.values(other))for(const row of rows)row.companyCode='SYN_B';
  const result=planMasterCsvAgainstSnapshot(csvBundle(empty()),other,'SYN_A');
  assert.equal(result.status,'HOLD');assert.equal(result.writeCount,0);assert.deepEqual(result.counts,{});
  assert.ok(result.issues.every(issue=>issue.side==='target'&&issue.code==='TARGET_COMPANY_MISMATCH'));
  assert.equal(planMasterCsvAgainstSnapshot(csvBundle(empty()),fixture(),'REAL').status,'HOLD');
  return true;
 });
 check('mapped CSV refuses zero quantity with sanitized source and target field positions',()=>{
  const a=project();a.boqItem[0].quantity='0.0000';a.boqItem[0].description='SYNTHETIC_PRIVATE_MARKER';
  for(const [side,source,target] of [['source',a,seed()],['target',empty(),a]]){
   const result=planMasterCsvIntake(csvBundle(source),csvBundle(target));
   assert.equal(result.status,'HOLD');
   assert.deepEqual(result.issues.filter(issue=>issue.code==='BOQ_QUANTITY_NOT_POSITIVE'),[{side,kind:'boqItem',row:1,code:'BOQ_QUANTITY_NOT_POSITIVE',field:'quantity'}]);
   assert.equal(result.writeCount,0);assert.doesNotMatch(JSON.stringify(result),/SYNTHETIC_PRIVATE_MARKER/);
  }
  return true;
 });
 check('CSV rejects missing and unknown tables without invoking accessors',()=>{
  const source=csvBundle(project());delete source.employee;source.salary='SECRET_PAYROLL';
  const result=planMasterCsvIntake(source,csvBundle(seed()));
  if(!code(result,'CSV_BUNDLE_SHAPE')||JSON.stringify(result).includes('SECRET_PAYROLL'))return false;
  const accessor=csvBundle(project());let called=false;
  Object.defineProperty(accessor,'employee',{get(){called=true;return '';}});
  return code(planMasterCsvIntake(accessor,csvBundle(seed())),'CSV_BUNDLE_SHAPE')&&!called;
 });
 check('CSV rejects duplicate and unmapped private columns',()=>{
  const source=csvBundle(project());source.uom=source.uom.replace('"uomName"','"uomCode"');
  source.employee=source.employee.replace('"jobTitle"','"salary"');
  const result=planMasterCsvIntake(source,csvBundle(seed()));
  return result.issues.filter(issue=>issue.code==='CSV_HEADER').length===2&&!JSON.stringify(result).includes('salary');
 });
 check('CSV rejects malformed quotes and short rows with sanitized physical row positions',()=>{
  const source=csvBundle(project());source.uom+='"SECRET"unexpected';source.material+='"SYN_A"\n';
  const result=planMasterCsvIntake(source,csvBundle(seed()));
  assert.deepEqual(result.issues,[{side:'source',kind:'uom',row:2,code:'CSV_SYNTAX'},
   {side:'source',kind:'material',row:2,code:'CSV_ROW_WIDTH'}]);
  return !JSON.stringify(result).includes('SECRET');
 });
 check('CSV uses existing synthetic scope, formula and strict numeric validation',()=>{
  const source=project();source.company[0].companyCode='REAL';source.material[0].materialName='=DO_NOT_RUN';
  const csv=csvBundle(source);csv.uom=csv.uom.replace('"0"','"00"');
  const result=planMasterCsvIntake(csv,csvBundle(seed()));
  return code(result,'SYNTHETIC_COMPANY_REQUIRED')&&result.issues.some(issue=>issue.field==='decimalPlaces'&&issue.code==='INVALID_FIELD')&&
   result.issues.some(issue=>issue.field==='materialName'&&issue.code==='INVALID_FIELD')&&!JSON.stringify(result).includes('DO_NOT_RUN');
 });
 check('CSV stops at the existing maximum number of rows',()=>{
  const source=csvBundle(project());const repeated=source.company.split('\r\n')[1]+'\r\n';
  source.company+=repeated.repeat(5000);
  const result=planMasterCsvIntake(source,csvBundle(seed()));
  return result.issues.some(issue=>issue.kind==='company'&&issue.row===5001&&issue.code==='CSV_ROW_LIMIT')&&result.writeCount===0;
 });
 check('the synthetic CSV command emits a read-only plan or a sanitized nonzero hold',()=>{
  const cli=fileURLToPath(new URL('./data-master-intake.mjs',import.meta.url));
  const run=input=>spawnSync(process.execPath,[cli],{input,encoding:'utf8'});
  const pass=run(JSON.stringify({source:csvBundle(project()),target:csvBundle(seed())}));
  assert.equal(pass.status,0);
  assert.deepEqual(JSON.parse(pass.stdout),planMasterIntake(project(),seed()));
  const hold=run('{"SECRET_MALFORMED_INPUT":');
  assert.equal(hold.status,1);
  assert.equal(JSON.parse(hold.stdout).issues[0].code,'CSV_ENVELOPE_INVALID');
  return !(hold.stdout+hold.stderr).includes('SECRET_MALFORMED_INPUT');
 });
}
cases((name,fn)=>test(name,()=>assert.equal(fn(),true)));
