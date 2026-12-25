import assert from 'node:assert/strict';
import test from 'node:test';
import {labourCost,splitCost} from '../../dist/payroll/payroll-labour-cost.js';
const amounts=(cost,...minutes)=>splitCost(cost,minutes.map((m,i)=>({projectId:'p'+i,minutes:m}))).map(x=>x.amount);
test('labour cost is pay before employee deductions plus company contributions',()=>{
 const lines=[['BASE','1000.00'],['LATE','-50.00'],['POSITION','100.00'],['SSO','-52.50'],['FUND','-10.00'],['TAX','-5.00']].map(([code,amount])=>({code,amount}));
 assert.equal(labourCost({lines,company:{sso:'52.50',fund:'20.00'}}),'1122.50');
});
test('shares follow hours and never lose or invent a satang',()=>{
 assert.deepEqual(amounts('1000.00',4800,1200),['800.00','200.00']);assert.deepEqual(amounts('100.00',1,1,1).sort(),['33.33','33.33','33.34']);assert.deepEqual(amounts('-0.05',1,1).sort(),['-0.02','-0.03']);
 for(const [cost,m] of [['12345.67',[7,11,13]],['0.01',[480,480,1]],['99999.99',[333,1,250]]])assert.equal(amounts(cost,...m).reduce((s,x)=>s+Math.round(Number(x)*100),0),Math.round(Number(cost)*100));
 assert.deepEqual(splitCost('10.00',[{projectId:'a',minutes:60},{projectId:null,minutes:60},{projectId:'a',minutes:60}]).map(x=>[x.projectId,x.minutes]),[[null,60],['a',120]]);
 assert.equal(splitCost('10.00',[]),null);
});
