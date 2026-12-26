import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve:(specifier,context,next)=>next(/^\.\/payroll-[a-z]+$/.test(specifier)?specifier+'.ts':specifier,context)});
const {amountOf,compareMonth,compareTemplate,comparisonCsv,decodeFile,readFile,satang}=await import('../payroll/payroll-compare.ts');
hook.deregister();
const line=(employeeCode,net,lines=[],c={})=>({employeeCode,employeeName:'Name '+employeeCode,problems:[],result:{net,lines:lines.map(([code,amount])=>({code,amount})),company:{sso:'5.00',fund:'2.00'}},...c});
const run=(half,...employees)=>({half,employees});
const read=text=>{const {rows,problems}=readFile(text);assert.deepEqual(problems,[]);return rows;};
const bad=text=>readFile(text).problems.map(p=>p.code);
test('amounts are exact and unclear ones are refused',()=>{
 for(const [text,value] of [['1,234.50',123450n],['0',0n],['-5.1',-510n],['(20.00)',-2000n],['฿ 10',1000n],['1234567.89',123456789n],['7.500',750n],['0.29',29n]])assert.equal(satang(text),value,text);
 for(const text of ['','1.234','1,23','12,34.00','x','1e3','--1','(-1)','1.2.3'])assert.equal(satang(text),null,text);
 assert.deepEqual([amountOf(-5n),amountOf(123450n),amountOf(0n)],['-0.05','1234.50','0.00']);
});
test('equal figures match, and each differing item is shown separately',()=>{
 const runs=[run('FIRST',line('T1','90.00',[['BASE','100.00'],['TAX','-10.00']]),line('T2','50.00',[['BASE','50.00']]))];
 const result=compareMonth(runs,read('Employee code,Pay round,Net pay,Basic pay,Withholding tax,Reason for difference\nt1,First half,90,100,10,\nT2,1,55.00,55.00,,Rate changed'));
 assert.deepEqual(result.rows.map(r=>[r.employeeCode,r.state]),[['T2','DIFFERENT'],['t1','SAME']]);
 assert.deepEqual(result.rows[0].differences,[{key:'NET',other:5500n,erp:5000n},{key:'BASE',other:5500n,erp:5000n}]);
 assert.deepEqual([result.same,result.explained,result.open,result.erpTotal,result.otherTotal],[1,1,0,14000n,14500n]);
});
test('several lines of one kind are added, and a listed zero is compared while an empty cell is not',()=>{
 const runs=[run('FIRST',line('T1','30.00',[['ADJUSTMENT','10.10'],['ADJUSTMENT','19.90']]))],head='Employee code,Pay round,Net pay,Adjustment,Overtime on a holiday\n';
 assert.equal(compareMonth(runs,read(head+'T1,First half,30,30,0')).rows[0].state,'SAME');assert.equal(compareMonth(runs,read(head+'T1,First half,30,,')).rows[0].state,'SAME');
 assert.deepEqual(compareMonth(runs,read(head+'T1,First half,30,0,')).rows[0].differences,[{key:'ADJUSTMENT',other:0n,erp:3000n}]);
});
test('people on one side only and unfinished ERP pay never count as matching',()=>{
 const runs=[run('FIRST',line('T1','1.00'),line('T2','2.00',[],{problems:['TAX_MISSING']}),line('T3','0',[],{result:null,problems:['RATES_NOT_APPROVED']}))];
 const result=compareMonth(runs,read('Employee code,Pay round,Net pay,Reason for difference\nT2,First half,2,Looks fine\nT3,First half,3,Later\nT9,First half,9,'));
 assert.deepEqual(result.rows.map(r=>[r.employeeCode,r.state,r.unfinished]),[['T1','ONLY_ERP',false],['T2','SAME',true],['T3','NOT_CALCULATED',true],['T9','ONLY_FILE',false]]);
 assert.deepEqual([result.same,result.explained,result.open],[0,0,4]);
});
test('a whole month is compared with both rounds, and never with only one',()=>{
 const first=run('FIRST',line('T1','10.00',[['BASE','10.00']])),second=run('SECOND',line('T1','20.00',[['BASE','20.00']])),file=read('Employee code,Pay round,Net pay,Basic pay,Company social security\nT1,Whole month,30,30,10');
 assert.deepEqual(compareMonth([first,second],file).rows.map(r=>r.state),['SAME']);assert.deepEqual(compareMonth([first],file).rows.map(r=>r.state),['NOT_CALCULATED']);
 // Hired in the second half: the first round exists but does not list this person.
 assert.equal(compareMonth([run('FIRST'),second],read('Employee code,Pay round,Net pay\nT1,Whole month,20')).rows[0].state,'SAME');
});
test('a file that cannot be read completely is refused with the row',()=>{
 const head='Employee code,Pay round,Net pay\n';
 assert.deepEqual(bad(''),['NO_HEADER']);assert.deepEqual(bad(head),['NO_ROWS']);assert.deepEqual(bad(head+'"T1,First half,1'),['QUOTE']);
 assert.deepEqual(bad('Employee code,Pay round,Net pay,Bonus\nT1,1,1,5'),['COLUMN_UNKNOWN']);assert.deepEqual(bad('Employee code,Pay round,Net pay,net PAY\nT1,1,1,5'),['COLUMN_TWICE']);
 assert.deepEqual(bad(head+'T1,1,1,99'),[]);
 assert.deepEqual(readFile(head+',1,1\nT1,July,1\nT2,1,\nT3,1,1.234\nT4,1,1\nt4,1,1\nT5,1,1\nT5,Whole month,2').problems.map(p=>[p.row,p.code]),[[2,'CODE_MISSING'],[3,'HALF_INVALID'],[4,'NET_MISSING'],[5,'AMOUNT_INVALID'],[7,'PERSON_TWICE'],[9,'PERSON_TWICE']]);
});
test('files from Excel, pasted cells and Thai text are read',()=>{
 assert.deepEqual(read('Employee code\tName\tPay round\tNet pay\r\nT1\tสมชาย\t2\t1,000.00\r\n').map(r=>[r.employeeName,r.half,r.amounts.NET]),[['สมชาย','SECOND',100000n]]);
 assert.equal(read('Employee code;Pay round;Net pay\nT1;1;"1,000.00"')[0].amounts.NET,100000n);
 assert.equal(decodeFile(new Uint8Array([0xca,0xc1])),'สม');assert.equal(decodeFile(new TextEncoder().encode('สม')),'สม');
});
test('the blank file can be filled in and read back, and shows no ERP amount',()=>{
 const runs=[run('FIRST',line('T1','77.77',[['BASE','77.77']],{employeeName:'=A,"b"'}))],text=compareTemplate(runs);
 assert.ok(!text.includes('77.77'));assert.deepEqual(bad(text),['NET_MISSING']);
 const [head,row]=text.split('\r\n'),filled=head+'\r\n'+row.replace('"First half",""','"First half","77.77"'),[one]=read(filled);
 assert.deepEqual([one.employeeCode,one.employeeName,one.amounts],['T1','=A,"b"',{NET:7777n}]);
});
test('the result file keeps every difference and cannot start a formula',()=>{
 const runs=[run('FIRST',line('T1','50.00',[['BASE','50.00']]))],result=compareMonth(runs,read('Employee code,Pay round,Net pay,Basic pay,Reason for difference\nT1,1,55,55,=1+1')),rows=comparisonCsv('2026-01',result).split('\r\n');
 assert.equal(rows.length,3);assert.ok(rows[1].includes('"Net pay",55.00,50.00,-5.00'));assert.ok(rows[2].includes('"Basic pay",55.00,50.00,-5.00'));assert.ok(rows[1].endsWith('"\'=1+1"'));
});
