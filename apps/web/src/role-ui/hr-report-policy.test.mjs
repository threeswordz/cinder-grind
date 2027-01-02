import assert from 'node:assert/strict';
import test from 'node:test';
import {clockText,leaveText,monthCsv,placeName,totalPeople} from '../hr/hr-report-policy.ts';
const row=(c={})=>({id:'1',employeeCode:'E1',employeeName:'=Name',employmentForm:'PERMANENT',siteKind:'SITE',place:'P1 · Site',days:2,minutes:970,overtimeMinutes:90,overtimeEstimated:true,leave:{SICK:0.5},...c});
const report=(c={})=>({month:'2026-01',start:'2026-01-01',end:'2026-01-31',wholeCompany:true,sheetsWaiting:0,headcount:[{place:null,employmentForm:'PERMANENT',count:2},{place:'P1 · Site',employmentForm:'PROBATION',count:1}],rows:[row()],...c});
test('the Excel file adds up, keeps its columns and cannot start a formula',()=>{
 const [head,one]=monthCsv(report()).split('\r\n');assert.equal(head.split(',').length,13);assert.equal(one.split(',').length,13);assert.ok(one.includes(`"'=Name"`)&&one.includes(',2,16.17,1.50,"Requested time; actual not recorded",0.5,0,'));
 const site=monthCsv(report({wholeCompany:false,rows:[row({leave:null})]}));assert.ok(!site.includes('leave'));
});
test('totals and places read clearly',()=>{
 assert.equal(totalPeople(report()),3);assert.equal(clockText(65),'1:05');assert.equal(leaveText(row()),'Sick 0.5');assert.equal(leaveText(row({leave:null})),'');assert.deepEqual([placeName(report(),null),placeName({wholeCompany:false},null)],['Office or no project','Working here from another place']);
});
