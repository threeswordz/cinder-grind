import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve:(specifier,context,next)=>next(/^\.\/payroll-[a-z]+$/.test(specifier)?specifier+'.ts':specifier,context)});
const {finishedMonths,monthCsv}=await import('../payroll/payroll-month.ts');
hook.deregister();
const person=(id,net,lines,name='Name '+id)=>({employeeId:id,employeeCode:id,employeeName:name,net,cost:net,lines:lines.map(([code,amount])=>({code,amount})),company:{sso:'5.10',fund:'0.20'}});
const half=(day,payDate,...rows)=>({periodStart:'2026-11-'+day,periodEnd:'',payDate,total:'0',projects:[],rows});
const table=text=>{assert.ok(text.startsWith('\uFEFF'));return text.slice(1).split('\r\n').map(row=>row.split(',').map(value=>value.replace(/^"|"$/g,'')));};
const run=(periodStart,state)=>({id:periodStart+state,periodStart:periodStart+'T00:00:00.000Z',state});
test('only a month with both halves approved can be sent',()=>{
 const runs=[run('2026-12-01','APPROVED'),run('2026-11-16','APPROVED'),run('2026-11-01','PAID'),run('2026-10-16','REVIEWED'),run('2026-10-01','PAID'),run('2026-09-01','PAID'),run('2026-09-16','PAID')];
 assert.deepEqual(finishedMonths(runs).map(item=>[item.month,item.halves.map(h=>h.periodStart.slice(8,10))]),[['2026-11',['01','16']],['2026-09',['01','16']]]);
});
test('both halves are added exactly, one row per person, including people in one half only',()=>{
 const first=half('01','2026-11-20',person('T2','0.30',[['BASE','0.10'],['ADJUSTMENT','0.10'],['ADJUSTMENT','0.10']]),person('T1','95.00',[['BASE','100.00'],['TAX','-5.00']]));
 const second=half('16','2026-12-05',person('T1','190.05',[['BASE','200.00'],['TAX','-9.95']]),person('T3','7.00',[['CORRECTION','7.00']]));
 const [head,...rows]=table(monthCsv('2026-11',[first,second]));
 assert.deepEqual(head,['Month','Employee code','Name','Pay dates','Basic pay','Withholding tax','Adjustment','Correction of an earlier period','Net pay','Company social security','Company welfare fund']);
 assert.deepEqual(rows,[
  ['2026-11','T1','Name T1','2026-11-20 / 2026-12-05','300.00','-14.95','0.00','0.00','285.05','10.20','0.40'],
  ['2026-11','T2','Name T2','2026-11-20','0.10','0.00','0.20','0.00','0.30','5.10','0.20'],
  ['2026-11','T3','Name T3','2026-12-05','0.00','0.00','0.00','7.00','7.00','5.10','0.20']]);
});
test('no file when a half is missing or swapped, or a row does not add up; an unnamed pay line is kept',()=>{
 const a=half('01','x',person('T1','1.00',[['BASE','1.00']])),b=half('16','y',person('T1','1.00',[['BASE','1.00']]));
 for(const halves of [[a],[b,a],[a,a]])assert.throws(()=>monthCsv('2026-11',halves),/HALVES/);
 assert.throws(()=>monthCsv('2026-10',[a,b]),/HALVES/);
 assert.throws(()=>monthCsv('2026-11',[a,half('16','y',person('T1','2.00',[['BASE','1.00']]))]),/TOTAL/);
 assert.throws(()=>monthCsv('2026-11',[a,half('16','y',person('T1','x',[]))]),/AMOUNT/);
 assert.deepEqual(table(monthCsv('2026-11',[a,half('16','y',person('T1','2.00',[['BONUS','2.00']]))]))[0].slice(4,7),['Basic pay','BONUS','Net pay']);
});
test('a name cannot start a formula, and headings follow the chosen language',()=>{
 const text=monthCsv('2026-11',[half('01','x',person('T1','0.00',[],'=1+1')),half('16','y')],'th');
 assert.match(text,/"'=1\+1"/);assert.match(text,/รหัสพนักงาน/);assert.doesNotMatch(text.split('\r\n')[0],/[A-Za-z]{3}/);
});
