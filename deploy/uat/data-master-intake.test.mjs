import assert from 'node:assert/strict';
import test from 'node:test';
import {planMasterIntake} from './data-master-intake.mjs';
function cases(check){
 const empty=()=>({company:[],uom:[],supplier:[],employee:[],material:[],documentType:[]});
 const fixture=()=>({...empty(),company:[{companyCode:'SYN_A',companyName:'Example',baseCurrencyCode:'THB',isActive:true}],uom:[{companyCode:'SYN_A',uomCode:'EA',uomName:'Each',decimalPlaces:0,isActive:true}],material:[{companyCode:'SYN_A',materialCode:'M1',materialName:'Sample',description:null,defaultUomCode:'EA',materialCategory:null,isActive:true}],documentType:[{companyCode:'SYN_A',documentTypeCode:'D1',documentTypeName:'Receipt',isActive:true}]});
 check('new synthetic master rows are classified, never written',()=>{const v=planMasterIntake(fixture(),empty());return v.status==='SYNTHETIC_INSERT_PLAN_ONLY'&&v.counts.material.new===1&&v.writeCount===0&&!v.actualImport;});
 check('exact existing rows are unchanged',()=>{const v=planMasterIntake(fixture(),fixture());return v.issues.length===0&&v.counts.uom.unchanged===1&&v.counts.material.new===0;});
 check('changed existing record holds without leaking values',()=>{const a=fixture(),b=fixture();a.material[0].materialName='SECRET-VALUE';const v=planMasterIntake(a,b);return v.status==='HOLD'&&v.counts.material.conflict===1&&!JSON.stringify(v).includes('SECRET-VALUE');});
 check('duplicate source key holds',()=>{const a=fixture();a.material.push({...a.material[0]});return planMasterIntake(a,empty()).issues.some(x=>x.code==='DUPLICATE_KEY');});
 check('foreign Company UOM cannot satisfy source',()=>{const a=fixture();a.uom[0].companyCode='SYN_B';return planMasterIntake(a,empty()).issues.some(x=>x.code==='UOM_REFERENCE_NOT_ACTIVE');});
 check('inactive UOM holds',()=>{const a=fixture();a.uom[0].isActive=false;return planMasterIntake(a,empty()).issues.some(x=>x.code==='UOM_REFERENCE_NOT_ACTIVE');});
 check('already existing active reference is usable',()=>{const a=fixture(),b=fixture();a.company=[];a.uom=[];b.material=[];return planMasterIntake(a,b).status==='SYNTHETIC_INSERT_PLAN_ONLY';});
 check('target-only rows do not imply deletion',()=>{const v=planMasterIntake(empty(),fixture());return v.status==='SYNTHETIC_INSERT_PLAN_ONLY'&&v.counts.material.targetOnly===1&&v.writeCount===0;});
 check('missing dataset and unknown data rejected',()=>{const a=fixture();delete a.uom;a.secret=[];return planMasterIntake(a,empty()).issues.some(x=>x.code==='SNAPSHOT_SHAPE');});
 check('real Company denied',()=>{const a=fixture();a.company[0].companyCode='MKE';return planMasterIntake(a,empty()).issues.some(x=>x.code==='SYNTHETIC_COMPANY_REQUIRED');});
 check('formula-like values blocked',()=>{const a=fixture();a.material[0].materialName='=1+1';return planMasterIntake(a,empty()).issues.some(x=>x.code==='INVALID_FIELD');});
 check('invalid UOM precision denied',()=>{const a=fixture();a.uom[0].decimalPlaces=5;return planMasterIntake(a,empty()).issues.some(x=>x.code==='INVALID_FIELD');});
 check('unmapped sensitive field denied',()=>{const a=fixture();a.employee=[{companyCode:'SYN_A',employeeCode:'E',employeeName:'Example',jobTitle:null,isActive:true,salary:'PRIVATE'}];const v=planMasterIntake(a,empty());return v.issues.some(x=>x.code==='ROW_SHAPE')&&!JSON.stringify(v).includes('PRIVATE');});
 check('valid Thai Unicode retained without normalization guessing',()=>{const a=fixture();a.material[0].materialName='วัสดุ';return planMasterIntake(a,empty()).status==='SYNTHETIC_INSERT_PLAN_ONLY';});
}
cases((name,fn)=>test(name,()=>assert.equal(fn(),true)));
