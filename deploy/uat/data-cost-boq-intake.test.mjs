import assert from 'node:assert/strict';
import test from 'node:test';
import {planCostBoqIntake} from './data-cost-boq-intake.mjs';
function cases(check){
 const empty=()=>({header:[],section:[],line:[]});
 const refs=()=>({project:[{companyCode:'SYN_A',projectCode:'P1',isActive:true}],uom:[{companyCode:'SYN_A',uomCode:'EA',isActive:true,decimalPlaces:0}],wbs:[{companyCode:'SYN_A',projectCode:'P1',wbsCode:'W1',isActive:true}],costCode:[{companyCode:'SYN_A',costCode:'C1',isActive:true}]});
 const source=()=>({header:[{companyCode:'SYN_A',projectCode:'P1',boqName:'Cost BOQ',currencyCode:'THB'}],section:[{companyCode:'SYN_A',projectCode:'P1',sectionCode:'S1',sectionName:'Materials',sortOrder:1,isActive:true}],line:[{companyCode:'SYN_A',projectCode:'P1',sectionCode:'S1',itemCode:'I1',description:'Raw material',quantity:'100.0000',uomCode:'EA',rate:'12.5000',wbsCode:'W1',costCode:'C1',sortOrder:1,isActive:true}]});
 const has=(a,b,c,d=refs())=>planCostBoqIntake(a,b,d).issues.some(i=>i.code===c);
 check('synthetic raw Cost BOQ graph without side effects',()=>{const x=planCostBoqIntake(source(),empty(),refs());return x.status==='SYNTHETIC_COST_BOQ_PLAN_ONLY'&&x.counts.line.new===1&&x.writeCount===0&&!x.approvalCreated;});
 check('unchanged mapped BOQ',()=>{const x=planCostBoqIntake(source(),source(),refs());return x.issues.length===0&&x.counts.line.unchanged===1;});
 check('target-only remains untouched',()=>{const x=planCostBoqIntake(empty(),source(),refs());return x.issues.length===0&&x.counts.line.targetOnly===1;});
 check('source line may use existing scoped header and section',()=>{const a=source(),b=source();a.header=[];a.section=[];b.line=[];return planCostBoqIntake(a,b,refs()).issues.length===0;});
 check('raw quantity conflict holds without leaking financial data',()=>{const a=source();a.line[0].rate='99999.9999';const x=planCostBoqIntake(a,source(),refs());return x.counts.line.conflict===1&&!JSON.stringify(x).includes('99999.9999');});
 check('same BOQ item cannot be duplicated across sections',()=>{const a=source();a.line.push({...a.line[0],sectionCode:'S2'});return has(a,empty(),'DUPLICATE_KEY');});
 check('unknown section and header',()=>{const a=source();a.header=[];a.section=[];return has(a,empty(),'HEADER_REFERENCE_MISSING')&&has(a,empty(),'SECTION_REFERENCE_NOT_ACTIVE');});
 check('inactive section',()=>{const a=source();a.section[0].isActive=false;return has(a,empty(),'SECTION_REFERENCE_NOT_ACTIVE');});
 check('wrong Company UOM',()=>{const d=refs();d.uom[0].companyCode='SYN_B';return has(source(),empty(),'UOM_REFERENCE_NOT_ACTIVE',d);});
 check('foreign Project WBS',()=>{const d=refs();d.wbs[0].projectCode='P2';return has(source(),empty(),'WBS_REFERENCE_NOT_ACTIVE',d);});
 check('cost code independent of project',()=>{const d=refs();d.costCode[0].isActive=false;return has(source(),empty(),'COST_CODE_REFERENCE_NOT_ACTIVE',d);});
 check('precision and decimal format',()=>{const a=source();a.line[0].quantity='1.0001';if(!has(a,empty(),'UOM_PRECISION_MISMATCH'))return false;a.line[0].quantity='1e3';return has(a,empty(),'INVALID_FIELD');});
 check('capacity guard prevents amount overflow',()=>{const a=source();a.line[0].quantity='99999999999999.0000';a.line[0].rate='99999999999999.0000';return has(a,empty(),'AMOUNT_CAPACITY_HOLD');});
 check('no injected amount, buffer or approval fields',()=>{const a=source();a.line[0].amount='1250';a.line[0].buffer='10';return has(a,empty(),'ROW_SHAPE');});
 check('real Company and non THB denied',()=>{const a=source();a.header[0].companyCode='MKE';a.header[0].currencyCode='SGD';return has(a,empty(),'SYNTHETIC_COMPANY_REQUIRED')&&has(a,empty(),'INVALID_FIELD');});
 check('inactive or missing Project denied',()=>{const d=refs();d.project[0].isActive=false;return has(source(),empty(),'PROJECT_REFERENCE_NOT_ACTIVE',d);});
 check('missing explicit active state rejected',()=>{const a=source();delete a.line[0].isActive;return has(a,empty(),'ROW_SHAPE');});
 check('accessor property not evaluated',()=>{const a=source();Object.defineProperty(a.line[0],'description',{enumerable:true,get(){throw Error('getter');}});return has(a,empty(),'ROW_SHAPE');});
}
cases((name,fn)=>test(name,()=>assert.equal(fn(),true)));
