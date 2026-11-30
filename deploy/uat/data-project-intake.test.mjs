import assert from 'node:assert/strict';
import test from 'node:test';
import {planProjectIntake} from './data-project-intake.mjs';
function cases(check){
 const empty=()=>({company:[],customer:[],statusReference:[],project:[],warehouse:[],wbs:[],costCode:[]});
 const target=()=>({...empty(),company:[{companyCode:'SYN_A',isActive:true}],statusReference:[{companyCode:'SYN_A',entityType:'PROJECT',statusCode:'SYN_ACTIVE',isActive:true}]});
 const source=()=>({...empty(),customer:[{companyCode:'SYN_A',customerCode:'C1',customerName:'Example',isActive:true}],project:[{companyCode:'SYN_A',projectCode:'P1',projectName:'Example',customerCode:'C1',statusCode:'SYN_ACTIVE',contractValue:'100.00',contractCurrencyCode:'THB',plannedStartDate:'2027-01-01',plannedCompletionDate:'2027-03-31',location:null,description:null,isActive:true}],warehouse:[{companyCode:'SYN_A',warehouseCode:'W1',warehouseName:'Site',projectCode:'P1',isSiteWarehouse:true,location:null,isActive:true}],wbs:[{companyCode:'SYN_A',projectCode:'P1',wbsCode:'B1',wbsName:'Root',parentWbsCode:null,isActive:true}],costCode:[{companyCode:'SYN_A',costCode:'CC1',costName:'Materials',isActive:true}]});
 const has=(a,b,code)=>planProjectIntake(a,b).issues.some(i=>i.code===code);
 check('new mapped project graph, no writes',()=>{const r=planProjectIntake(source(),target());return r.status==='SYNTHETIC_PROJECT_PLAN_ONLY'&&r.counts.wbs.new===1&&r.writeCount===0;});
 check('exact retained synthetic graph classified unchanged',()=>{const a=source(),b={...a,...{company:target().company,statusReference:target().statusReference}};return planProjectIntake(a,b).counts.project.unchanged===1&&planProjectIntake(a,b).issues.length===0;});
 check('status must exist in target, never create',()=>{const a=source(),b=target();a.statusReference=b.statusReference;b.statusReference=[];return has(a,b,'LOOKUP_ONLY_REFERENCE_MISSING');});
 check('wrong Company customer',()=>{const a=source();a.customer[0].companyCode='SYN_B';return has(a,target(),'CUSTOMER_REFERENCE_NOT_ACTIVE');});
 check('invalid calendar date and noncanonical money',()=>{const a=source();a.project[0].plannedStartDate='2027-02-30';a.project[0].contractValue='1e3';return planProjectIntake(a,target()).issues.filter(i=>i.code==='INVALID_FIELD').length===2;});
 check('date order',()=>{const a=source();a.project[0].plannedStartDate='2027-04-01';return has(a,target(),'DATE_ORDER');});
 check('central warehouse cannot carry project',()=>{const a=source();a.warehouse[0].isSiteWarehouse=false;return has(a,target(),'WAREHOUSE_PROJECT_SHAPE');});
 check('two active site warehouses denied',()=>{const a=source();a.warehouse.push({...a.warehouse[0],warehouseCode:'W2'});return has(a,target(),'MULTIPLE_ACTIVE_SITE_WAREHOUSES');});
 check('inactive project cannot resolve site',()=>{const a=source();a.project[0].isActive=false;return has(a,target(),'PROJECT_REFERENCE_NOT_ACTIVE');});
 check('self and multi-node WBS cycles',()=>{const a=source();a.wbs[0].parentWbsCode='B1';if(!has(a,target(),'WBS_PARENT_CYCLE'))return false;a.wbs[0].parentWbsCode='B2';a.wbs.push({...a.wbs[0],wbsCode:'B2',parentWbsCode:'B1'});return has(a,target(),'WBS_PARENT_CYCLE');});
 check('missing WBS parent and valid parent',()=>{const a=source();a.wbs.push({...a.wbs[0],wbsCode:'B2',parentWbsCode:'B1'});if(planProjectIntake(a,target()).issues.length)return false;a.wbs[1].parentWbsCode='OTHER';return has(a,target(),'WBS_PARENT_NOT_ACTIVE');});
 check('existing project conflict does not expose raw value',()=>{const a=source(),b={...source(),company:target().company,statusReference:target().statusReference};a.project[0].projectName='SECRET-RAW';const r=planProjectIntake(a,b);return r.status==='HOLD'&&r.counts.project.conflict===1&&!JSON.stringify(r).includes('SECRET-RAW');});
 check('unknown field and accessor rejected without invoking getter',()=>{const a=source();Object.defineProperty(a.project[0],'projectName',{enumerable:true,get(){throw Error('getter executed');}});return has(a,target(),'ROW_SHAPE');});
 check('real company rejected',()=>{const a=source();a.customer[0].companyCode='MKE';return has(a,target(),'SYNTHETIC_COMPANY_REQUIRED');});
 check('unmapped active flag is not defaulted',()=>{const a=source();delete a.wbs[0].isActive;return has(a,target(),'ROW_SHAPE');});
 check('cost code independent of WBS and no deletes',()=>{const b={...source(),company:target().company,statusReference:target().statusReference};const r=planProjectIntake(empty(),b);return r.issues.length===0&&r.counts.costCode.targetOnly===1&&r.writeCount===0;});
}
cases((name,fn)=>test(name,()=>assert.equal(fn(),true)));
