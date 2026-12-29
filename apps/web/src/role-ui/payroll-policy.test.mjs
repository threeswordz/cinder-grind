import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve:(specifier,context,next)=>next(/^\.\/payroll-[a-z]+$/.test(specifier)?specifier+'.ts':specifier,context)});
const {hoursToMinutes,lineBody,lineForm,runSteps,transferCsv,approvedText,withApproved,accountantCsv,fundCsv,hoursCsv,fixBodies,fixForms}=await import('../payroll/payroll-policy.ts');
hook.deregister();
const user=(id,...n)=>({id,permissions:n.map(x=>'hr.payroll.'+x)}),run=(state,c={})=>({state,events:[{action:'START',actor:{id:'koh'}}],employees:[{problems:[],payments:[]}],...c});
test('unknown tax is sent as unknown, never as zero, and unfinished rows block saving',()=>{
 const form=lineForm(null,4830);assert.equal(form.hours,'80:30');assert.deepEqual([lineBody(form,true).workedMinutes,lineBody(form,true).tax],[4830,null]);assert.equal(lineBody(form,false).workedMinutes,null);
 for(const c of [{hours:'8.5'},{tax:'x'},{priorEmployee:'5'},{time:[{date:'',kind:'LATE',minutes:'5'}]},{adjustments:[{amount:'5',note:' '}]}])assert.equal(lineBody({...form,...c},true),null,JSON.stringify(c));
 assert.equal(hoursToMinutes('8:60'),null);
});
test('steps follow the person, the state and who prepared the payroll',()=>{
 const koh=user('koh','prepare'),nancy=user('nancy','approve','prepare');
 assert.equal(runSteps(run('DRAFT'),koh).review,true);assert.equal(runSteps(run('DRAFT',{employees:[{problems:['TAX_MISSING'],payments:[]}]}),koh).review,false);assert.equal(runSteps(run('REVIEWED'),koh).approve,false);
 assert.deepEqual([runSteps(run('REVIEWED'),nancy).approve,runSteps(run('REVIEWED'),nancy).standIn,runSteps(run('REVIEWED',{events:[{action:'SAVE',actor:{id:'nancy'}}]}),nancy).standIn],[true,false,true]);
 assert.equal(runSteps(run('APPROVED',{employees:[{problems:[],payments:[1]}]}),nancy).giveBack,false);assert.equal(runSteps(run('APPROVED'),user('porn','transfer')).transfer,true);
});
test('cancelling is for a payroll never approved, and reversing for recorded transfers',()=>{
 const koh=user('koh','prepare'),ben=user('ben','approve');
 assert.deepEqual([runSteps(run('DRAFT'),koh).cancel,runSteps(run('DRAFT',{events:[{action:'APPROVE',actor:{id:'ben'}}]}),koh).cancel,runSteps(run('REVIEWED'),koh).cancel,runSteps(run('DRAFT'),ben).cancel],[true,false,false,false]);
 assert.deepEqual([runSteps(run('APPROVED'),ben).reverse,runSteps(run('PAID'),ben).reverse,runSteps(run('DRAFT'),ben).reverse,runSteps(run('PAID'),koh).reverse,runSteps(run('CANCELLED'),koh).edit],[true,true,false,false,false]);
});
test('the transfer file keeps leading zeros and cannot start a formula from a name',()=>{
 const text=transferCsv([{employeeCode:'T1',employeeName:'=1+1',bankName:'B',accountNumber:'0012345678',accountHolder:null,amount:'10.00'}]);assert.ok(text.includes('"\'=1+1"'));assert.ok(text.includes('"=""0012345678"""'));
});
test('approved requests are copied once and HR still chooses how they are paid',()=>{
 const item=(c={})=>({date:'2026-01-05',kind:'LEAVE',leaveType:'ANNUAL',minutes:480,actual:true,changeWaiting:false,...c}),ot=item({kind:'OVERTIME',leaveType:null,minutes:60,actual:false});
 const rows=withApproved([],[item(),ot]);assert.deepEqual(rows,[{date:'2026-01-05',kind:'',minutes:'480'},{date:'2026-01-05',kind:'',minutes:''}]);assert.equal(lineBody({...lineForm(null,0),time:rows},true),null);
 assert.equal(withApproved([{date:'2026-01-05',kind:'PAID_LEAVE',minutes:'480'}],[item()]).length,1);assert.equal(withApproved([],[item({leaveType:'UNPAID'})])[0].kind,'UNPAID_LEAVE');assert.match(approvedText(ot),/actual time not recorded/);
});
test('the accountant file has one column per pay code and cannot start a formula',()=>{
 const row=(name,lines)=>({employeeId:name,employeeCode:'T1',employeeName:name,net:'90.00',cost:'0',company:{sso:'5.00',fund:'2.00'},lines:lines.map(([code,amount])=>({code,amount}))});
 const [head,one,two]=accountantCsv({periodStart:'2026-01-01',periodEnd:'2026-01-15',payDate:'2026-01-20',total:'0',projects:[],rows:[row('=A',[['BASE','100.00'],['ADJUSTMENT','0.10'],['ADJUSTMENT','0.20']]),row('B',[['TAX','-10.00']])]}).split('\r\n');
 assert.equal(head.split(',').length,one.split(',').length);assert.ok(one.includes("\"'=A\""));assert.ok(one.includes(',0.30,'));assert.ok(two.includes(',-10.00,')&&two.includes(',0.00,'));
});
test('hours and fund files show approved time and never invent a fund total',()=>{
 const row={employeeId:'1',employeeCode:'T1',employeeName:'@A',net:'0',cost:'0',lines:[],company:{sso:'5.00',fund:'2.00'},time:{late:30,absent:480,unpaidLeave:0,paidLeave:240,overtime:[{kind:'OT_WORKDAY',minutes:90}]},fundEmployee:'3.00',fund:{employee:'30.00',company:'20.00',total:'50.00',complete:true}},data={periodStart:'2026-01-01',periodEnd:'2026-01-15',payDate:'2026-01-20',total:'0',projects:[],rows:[row,{...row,fund:{...row.fund,complete:false}}]};
 const [head,one]=hoursCsv(data).split('\r\n'),columns=line=>line.match(/"(?:[^"]|"")*"|[^,]+/g).length;assert.equal(columns(head),11);assert.equal(columns(one),11);assert.ok(one.endsWith(',8.00,0.50,4.00,0.00,1.50,0.00,0.00'));assert.ok(one.includes(`"'@A"`));
 const [top,known,unknown]=fundCsv(data).split('\r\n');assert.equal(top.split(',').length,unknown.split(',').length);assert.ok(known.endsWith(',3.00,2.00,30.00,20.00,50.00'));assert.ok(unknown.includes('Opening balance missing')&&!unknown.includes('50.00'));
});
test('a correction starts from the paid figures and needs a reason and complete figures',()=>{
 const input={workedMinutes:4800,timeNote:null,time:[],tax:'0.00',priorSso:null,adjustments:[]},periods=[{periodStart:'2026-01-01',periodEnd:'2026-01-15',daily:true,input,net:'1.00'}];
 const [fix]=fixForms({...input,corrections:[{periodStart:'2026-01-01',note:'Missed hours',input}]});assert.equal(fix.form.hours,'80:00');
 assert.deepEqual(fixBodies([{...fix,form:{...fix.form,hours:'88'}}],periods),[{...input,workedMinutes:5280,periodStart:'2026-01-01',note:'Missed hours'}]);
 assert.equal(fixBodies([{...fix,note:' '}],periods),null);assert.equal(fixBodies([{...fix,form:{...fix.form,hours:'x'}}],periods),null);assert.deepEqual([fixForms(null),fixBodies([],periods)],[[],[]]);
});
test('new rates are sent only when HR ticks them, and stay ticked when the line is opened again',()=>{
 const input={workedMinutes:null,timeNote:null,time:[],tax:'0.00',priorSso:null,adjustments:[]},periods=[{periodStart:'2026-01-01',periodEnd:'2026-01-15',daily:false,input,net:'1.00',newRates:true}],row={periodStart:'2026-01-01',note:'Raise',input};
 const [plain]=fixForms({...input,corrections:[row]}),[ticked]=fixForms({...input,corrections:[{...row,latestRates:true}]});
 assert.deepEqual([plain.latestRates,ticked.latestRates],[false,true]);assert.ok(!('latestRates' in fixBodies([plain],periods)[0]));assert.equal(fixBodies([ticked],periods)[0].latestRates,true);
});
