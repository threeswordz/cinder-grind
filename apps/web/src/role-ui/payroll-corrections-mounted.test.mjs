import assert from 'node:assert/strict';
import test from 'node:test';
import {withMountedPage} from './mounted-page.mjs';

// The real Payroll screen in headless Chrome with a stubbed API (owner decisions D6, D7 and D10).
const fixture=`
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {PayrollWorkspace} from '/src/payroll/PayrollWorkspace.tsx';
const state=window.mounted={mode:'draft',sent:[]};
const me={id:'u1',displayName:'Synthetic HR'},other={id:'u2',displayName:'Synthetic GM'};
const person=(payments)=>({left:false,employeeId:'e1',employeeCode:'W1',employeeName:'Synthetic worker',basis:'MONTHLY',input:null,attendanceMinutes:null,approvedTime:[],problems:[],outstanding:payments.length?'0.00':'100.00',paidTotal:payments.length?'100.00':'0.00',paymentState:payments.length?'PAID':'UNPAID',payments,unpaidPeriods:[],correctable:[],result:{net:'100.00',lines:[],warnings:[]}});
const reversal=by=>({id:'r1',state:'REQUESTED',reason:'Returned by the bank',evidenceReference:'RET-1',evidenceDate:'2026-02-06',requestedBy:by,decidedBy:null,decisionNote:null});
const run=()=>({id:'run',periodStart:'2026-02-01',periodEnd:'2026-02-15',payDate:'2026-02-20',version:4,totalNet:'100.00',totalOutstanding:'0.00',left:[],events:[],
  state:state.mode==='draft'?'DRAFT':'PAID',
  employees:[person(state.mode==='draft'?[]:[{id:'p1',paidOn:'2026-02-05',amount:'100.00',reference:'TRF-1',reversal:state.mode==='paid'?null:reversal(state.mode==='mine'?me:other)}])]});
const reply=data=>new Response(JSON.stringify({data}),{status:200,headers:{'Content-Type':'application/json'}});
window.confirm=()=>true;
window.fetch=async(input,init={})=>{
  const path=new URL(String(input)).pathname.replace('/api/v1','');
  if(path==='/auth/csrf')return new Response(JSON.stringify({data:{csrfToken:'synthetic'}}),{status:200});
  if(init.method==='POST'){state.sent.push([path,JSON.parse(init.body)]);return reply({id:'run',version:5});}
  if(path==='/hr/payroll/companies')return reply([{id:'c1',companyCode:'SYN',companyName:'Synthetic company'}]);
  if(path==='/hr/payroll/companies/c1')return reply({runs:[{id:'run',periodStart:'2026-02-01',periodEnd:'2026-02-15',payDate:'2026-02-20',version:4,state:run().state}],settings:[],
    employees:[{id:'e1',employeeCode:'W1',employeeName:'Synthetic worker',jobTitle:null,basis:'MONTHLY',own:state.mode==='own',profiles:[{id:'pr1',version:1,state:'SUBMITTED',effectiveFrom:'2026-02-01',maker:other,approvedBy:null,closeReason:null,rates:{baseRate:'100.00',position:'0',housingFood:'0',telephone:'0',vehicleCare:'0'}}]}]});
  if(path==='/hr/payroll/companies/c1/runs/run')return reply(run());
  return reply([]);
};
state.type=(label,value)=>{
  const field=[...document.querySelectorAll('.MuiTextField-root')].find(row=>row.querySelector('label')?.textContent.replace(/[^A-Za-z ]/g,'').trim()===label);
  const input=field?.querySelector('input');if(!input)return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));return true;
};
state.button=label=>[...document.querySelectorAll('button')].find(row=>row.textContent===label);
state.press=label=>{const button=state.button(label);if(!button||button.disabled)return false;button.click();return true;};
const client=new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});
window.mounted.show=()=>createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><PayrollWorkspace user={{id:'u1',companyId:'c1',permissions:['hr.payroll.view','hr.payroll.prepare','hr.payroll.approve','hr.payroll.rates']}}/></QueryClientProvider>);
`;

async function open({load,evaluate,until},mode){
  await load();
  await evaluate(`mounted.mode=${JSON.stringify(mode)};mounted.show()`);
  await until("mounted.press('Open 2026-02-01')");
  await until("document.body.innerText.includes('Synthetic worker')");
}

test('the payroll screen cancels, reverses and hides own decisions as the owner decided',async()=>{
  await withMountedPage(fixture,async page=>{
    const {load,evaluate,until,errors}=page,sent=()=>evaluate('JSON.stringify(mounted.sent)').then(JSON.parse);

    await open(page,'draft');
    assert.equal(await evaluate("mounted.button('Cancel this payroll').disabled"),true);
    await until("mounted.type('Reason to cancel','Wrong half month')");
    await until("mounted.press('Cancel this payroll')");
    await until('mounted.sent.length===1');
    let [path,body]=(await sent())[0];
    assert.equal(path,'/hr/payroll/companies/c1/runs/run/cancel');
    assert.deepEqual([body.expectedVersion,body.reason,typeof body.requestId],[4,'Wrong half month','string']);

    await open(page,'paid');
    await until("mounted.press('Reverse this transfer')");
    await until("mounted.type('Why the transfer did not happen','Returned by the bank')");
    assert.equal(await evaluate("mounted.button('Ask for reversal').disabled"),true);
    await until("mounted.type('Bank evidence reference','RET-1')");
    await until("mounted.type('Evidence date','2026-02-06')");
    await until("mounted.press('Ask for reversal')");
    await until('mounted.sent.length===1');
    [path,body]=(await sent())[0];
    assert.equal(path,'/hr/payroll/companies/c1/runs/run/reverse');
    assert.deepEqual([body.paymentId,body.reason,body.evidenceReference,body.evidenceDate,'amount' in body],['p1','Returned by the bank','RET-1','2026-02-06',false]);

    // The requester cannot approve their own reversal; someone else can.
    await open(page,'mine');
    assert.equal(await evaluate("Boolean(mounted.button('Approve reversal'))"),false);
    await open(page,'requested');
    await until("mounted.press('Approve reversal')");
    await until('mounted.sent.length===1');
    [path,body]=(await sent())[0];
    assert.deepEqual([path,body.reversalId],['/hr/payroll/companies/c1/runs/run/reversal_approve','r1']);

    // Pay rates waiting for a decision offer none to the person they pay.
    for(const [mode,offered] of [['draft',true],['own',false]]){
      await load();
      await evaluate(`mounted.mode=${JSON.stringify(mode)};mounted.show()`);
      await until("mounted.press('Pay rates')");
      await until("document.body.innerText.includes('Synthetic worker')");
      assert.equal(await evaluate("Boolean(mounted.button('Approve these rates'))"),offered,mode);
    }
    assert.deepEqual(errors,[]);
  });
});
