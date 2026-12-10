// Finance-only history delta: actual Chromium with wall-clock CDP pointer input.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('../../apps/web/',import.meta.url));
const require=createRequire(path.join(root,'package.json'));
const {createServer,transformWithOxc}=await import(pathToFileURL(require.resolve('vite')).href);
const chrome=['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium','google-chrome','chromium','chromium-browser'].find(bin=>spawnSync(bin,['--version'],{stdio:'ignore'}).status===0);
assert.ok(chrome,'Actual Chromium required for Finance run browser proof');
const temporary=await mkdtemp(path.join(os.tmpdir(),'erp-finance-run-browser-'));
const harness=await readFile(new URL('./finance-payment-run-history-browser-fixture.tsx',import.meta.url),'utf8');
// The virtual TSX fixture is not an HTML scan entry. Prebundle its generated JSX
// runtimes before navigation so late discovery cannot reload the fixture mid-startup.
const vite=await createServer({root,configFile:false,optimizeDeps:{include:['react/jsx-runtime','react/jsx-dev-runtime']},server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'finance-run-history-browser-fixture',
 configureServer(server){server.middlewares.use((req,res,next)=>{
  if(req.url!=='/__financeRun-synthetic')return next();
  res.setHeader('Content-Type','text/html');
  res.end('<!doctype html><html><body><div id="root"></div><script type="module" src="/__financeRun-synthetic.tsx"></script></body></html>');
 });},
 resolveId(id){if(id==='/__financeRun-synthetic.tsx')return '\0finance-run-history.tsx';},
 async load(id){if(id==='\0finance-run-history.tsx')return transformWithOxc(harness,path.join(root,'__financeRun-synthetic.tsx'),{lang:'tsx',jsx:{runtime:'automatic'}});}
}]});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let child,ws,stderr='',seq=0,dialogError='';
const pending=new Map(),dialogs=[],startupErrors=[];
const allowedDialogs=new Set();
function send(method,params={}){
 return new Promise((resolve,reject)=>{
  const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},15000);
  pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));
 });
}
async function evaluate(expression){
 const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
 if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
 return r.result.value;
}
const call=(name,...args)=>evaluate('window.__financeRun.'+name+'(...'+JSON.stringify(args)+')');
async function until(fn,label,ms=15000){
 const end=Date.now()+ms;
 while(Date.now()<end){
  if(dialogError)throw Error(dialogError);
  const v=await fn();if(v)return v;
  await sleep(80);
 }
 const diagnostic=await evaluate('window.__financeRun?.diagnostics()').catch(()=>null);
 throw Error(label+' '+JSON.stringify({fixture:diagnostic??null,startupErrors}));
}
async function click(kind,label,index=0){
 let previous=null;
 const point=await until(async()=>{
  const current=await call('locationOf',kind,label,index);
  const stable=current&&previous&&Math.abs(current.x-previous.x)<1&&Math.abs(current.y-previous.y)<1;
  previous=current;
  return stable?current:null;
 },'Missing stable clickable '+kind+' '+label+' #'+index);
 await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
 await send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',buttons:1,clickCount:1});
 await send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',buttons:0,clickCount:1});
}
const button=(label,index=0)=>click('button',label,index);
async function select(label,value,index=0){
 await evaluate('window.__financeRun.activeLabel='+JSON.stringify(label)+';window.__financeRun.activeIndex='+index);
 await click('select',label,index);
 await click('option',value);
 await until(async()=>await call('selectText',label,index)===value,'Select readback '+label+' '+value);
}
async function field(label,value,index=0){
 await until(()=>call('locationOf','field',label,index),'Missing field '+label);
 await call('setField',label,value,index);
}
const has=async text=>(await call('text')).includes(text);
const seen=text=>until(()=>has(text),'Missing rendered '+text);
const state=()=>call('state');
const idle=()=>until(async()=>{const d=await call('diagnostics');if(d.transportError)throw Error(d.transportError);return d.queries.every(q=>q.fetch==='idle');},'Queries did not settle');
const count=label=>call('buttonCount',label);
try{
 await vite.listen();
 const address=vite.httpServer.address();assert.ok(address&&typeof address==='object');
 const url='http://127.0.0.1:'+address.port+'/__financeRun-synthetic';
 child=spawn(chrome,['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--no-proxy-server','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+temporary,'--window-size=1280,1000','--disable-background-timer-throttling','about:blank'],{stdio:['ignore','ignore','pipe']});
 child.stderr.on('data',c=>{stderr=(stderr+c).slice(-4000);});
 let port;
 for(let i=0;i<150;i++){if(child.exitCode!==null)throw Error('Chromium exited '+stderr);try{port=Number((await readFile(path.join(temporary,'DevToolsActivePort'),'utf8')).split('\n')[0]);if(port>0)break;}catch{}await sleep(100);}
 assert.ok(port,'Missing owned Chromium debugger');
 const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
 const page=targets.find(t=>t.type==='page');assert.ok(page?.webSocketDebuggerUrl,'Missing Chromium page target');
 ws=new WebSocket(page.webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
 ws.addEventListener('message',event=>{
  const m=JSON.parse(event.data);
  if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);if(m.error)p.reject(Error(m.error.message));else p.resolve(m.result);return;}
  if(m.method==='Runtime.exceptionThrown'&&startupErrors.length<12){
   startupErrors.push(m.params.exceptionDetails?.exception?.description??m.params.exceptionDetails?.text??'Runtime exception');
  }
  if(m.method==='Page.javascriptDialogOpening'){
   const text=m.params.message;dialogs.push(text);if(!allowedDialogs.has(text))dialogError='Unexpected dialog '+text;
   void send('Page.handleJavaScriptDialog',{accept:allowedDialogs.has(text)}).catch(e=>{dialogError=String(e);});
  }
 });
 await send('Page.enable');await send('Runtime.enable');await send('Page.navigate',{url});
 await until(()=>evaluate('Boolean(window.__financeRun)'),'Fixture did not mount',30000);
 if(process.argv.includes('--pagination-only')){
  await call('mount','PAGED');await seen('Page 1');await idle();
  await select('Recorded submission group','2026-12-03 12:00:00 UTC · PAY-20 · 1 payments');
  await seen('SYN-PAGED-20 · THB 1.01 · SUBMITTED');
  await button('Older groups');await seen('Page 2');await idle();
  assert.ok(!await has('SYN-PAGED-20'));
  await select('Recorded submission group','2026-12-03 12:00:00 UTC · PAY-21 · 1 payments');
  await seen('SYN-PAGED-21 · THB 1.01 · SUBMITTED');
  assert.equal(await call('locationOf','button','Older groups'),null);
  await button('Newer groups');await seen('Page 1');await idle();assert.ok(!await has('SYN-PAGED-21'));
  await button('Older groups');await seen('Page 2');await idle();
  await button('Latest groups');await seen('Page 1');await idle();
  await call('mount','B');await seen('No recorded submission groups in this Project.');
  const facts=await state();assert.equal(facts.transportError,'');assert.equal(facts.writes,0);
  console.log('FINANCE_PAYMENT_RUN_PAGINATION_BROWSER_PASS: actual panel, explicit cursor, older/newer/latest, Project switch, no mutations');
 }else{
 const label='Recorded submission group', option='2026-12-03 12:00:00 UTC · PAY · 2 payments';
 await seen('Recent payment submission groups');await idle();
 await select(label,option);
 await seen('SYN-PAY-A · THB 90071992547409.93 · APPROVED');
 await seen('SYN-PAY-B · THB 1.20 · SUBMITTED');
 await seen('Recorded group total: THB 90071992547411.13');
 await seen('APPROVED: 1 · THB 90071992547409.93');
 await seen('SUBMITTED: 1 · THB 1.20');
 await select('Payment state','REJECTED');
 await seen('No payments in this state.');
 assert.equal(await count('Open recorded payment'),0);
 await select('Payment state','SUBMITTED');
 await seen('SYN-PAY-B · THB 1.20 · SUBMITTED');
 assert.ok(!await has('SYN-PAY-A'));
 assert.equal(await count('Open recorded payment'),1);
 await seen('Recorded group total: THB 90071992547411.13');
 await button('Open recorded payment');
 await select('Payment state','All payment states');
 assert.deepEqual((await state()).opened,['55555555-5555-4555-8555-555555555555']);
 // Exercise a genuine TanStack paused refetch with cached success data.
 const readsBeforePause=(await state()).reads;
 await call('online',false);await button('Refresh submission history');
 await until(async()=>{const d=await call('diagnostics');return d.queries.some(q=>q.status==='success'&&q.fetch==='paused');},'Expected paused successful cached query');
 await seen('Submission history unavailable.');
 assert.equal((await state()).reads,readsBeforePause,'Paused refetch must not reach transport');
 assert.ok(!await has('SYN-PAY-A'));assert.ok(!await has('SYN-PAY-B'));assert.ok(!await has('Recorded group total:'));assert.equal(await count('Open recorded payment'),0);
 await call('online',true);await idle();await seen('SYN-PAY-A · THB 90071992547409.93 · APPROVED');
 assert.equal(await count('Open recorded payment'),2);
 await call('mode','deny');await button('Refresh submission history');await seen('Submission history unavailable.');
 assert.ok(!await has('SYN-PAY-A'));assert.equal(await count('Open recorded payment'),0);
 await button('Refresh submission history');await seen('SYN-PAY-A · THB 90071992547409.93 · APPROVED');
 await call('mode','malformed');await button('Refresh submission history');await seen('Submission history unavailable.');
 assert.ok(!await has('SYN-PAY-B'));assert.equal(await count('Open recorded payment'),0);
 await button('Refresh submission history');await seen('SYN-PAY-A · THB 90071992547409.93 · APPROVED');
 await call('mode','hold');await button('Refresh submission history');
 await until(async()=>(await state()).pending,'Held response missing');
 // A fetch can start before React commits TanStack Query's fetching update.
 // Wait for the rendered loading state while the transport remains held;
 // then assert that neither stale member nor its action is present.
 await seen('Loading current submission history.');
 assert.equal((await state()).pending,true,'Held fetch must still be unresolved');
 assert.ok(!await has('SYN-PAY-A'),'Fetching history should not show stale members');
 assert.ok(!await has('SYN-PAY-B'),'Fetching history should not show stale members');
 assert.equal(await count('Open recorded payment'),0);
 await call('mount','B');await seen('No recorded submission groups in this Project.');
 await call('release');await sleep(200);assert.ok(!await has('SYN-PAY-A'));assert.equal(await count('Open recorded payment'),0);
 for(const kind of ['RECEIPT','SUPPLIER']){
  await call('mount',kind);await seen('Showing 3 of 3 allocations.');await idle();
  await seen('EVIDENCE-APPROVED');await seen('EVIDENCE-PENDING');await seen('EVIDENCE-HISTORICAL');
  const approvedSubtotal='APPROVED · 1 allocations · 1 payments · THB 4.00',pendingSubtotal='SUBMITTED · 1 allocations · 1 payments · THB 2.00',historicalSubtotal='CANCELLED · 1 allocations · 1 payments · THB 1.00';
  for(const subtotal of [approvedSubtotal,pendingSubtotal,historicalSubtotal])await seen(subtotal);
  for(const [choice,visible,hidden] of [
   ['Pending reservations','EVIDENCE-PENDING',['EVIDENCE-APPROVED','EVIDENCE-HISTORICAL']],
   ['Rejected or cancelled','EVIDENCE-HISTORICAL',['EVIDENCE-APPROVED','EVIDENCE-PENDING']],
   ['Approved allocations','EVIDENCE-APPROVED',['EVIDENCE-PENDING','EVIDENCE-HISTORICAL']]]){
    await select('Allocation status',choice);await seen('Showing 1 of 3 allocations.');await seen(visible);
    for(const marker of hidden)assert.ok(!await has(marker));
    const expected=choice==='Pending reservations'?pendingSubtotal:choice==='Rejected or cancelled'?historicalSubtotal:approvedSubtotal;
    await seen(expected);
    for(const subtotal of [approvedSubtotal,pendingSubtotal,historicalSubtotal])if(subtotal!==expected)assert.ok(!await has(subtotal));
    await seen('Approved allocated THB 4.00');await seen('Pending allocated THB 2.00');await seen('Outstanding THB 6.00');
  }
  await select('Allocation status','All allocations');await seen('Showing 3 of 3 allocations.');
  await call('mode','balance-drift');await button(kind==='RECEIPT'?'Refresh receipt allocation evidence':'Refresh payment evidence');
  await seen('Invoice balance and allocation evidence differ. Allocation details withheld.');
  assert.ok(!await has('EVIDENCE-APPROVED'));assert.ok(!await has('Approved allocated THB'));assert.ok(!await has('Showing 3 of 3 allocations.'));
  const refreshes=(await state()).balanceRefreshes;
  await button('Refresh invoice and allocation evidence');await seen('Showing 3 of 3 allocations.');
  assert.equal((await state()).balanceRefreshes,refreshes+1);await seen('Approved allocated THB 4.00');
  await call('mode','deny');await button(kind==='RECEIPT'?'Refresh receipt allocation evidence':'Refresh payment evidence');
  await seen(kind==='RECEIPT'?'Receipt allocation evidence unavailable.':'Payment evidence unavailable.');
  assert.ok(!await has('EVIDENCE-APPROVED'));assert.ok(!await has('Showing 3 of 3 allocations.'));assert.ok(!await has('Outstanding THB 6.00'));assert.ok(!await has('Selected allocation evidence by state'));
 }
 await call('mount','RETENTION');await seen('SYN-RET-A');await seen('THB Verified balance: 90071992547409.93');
 await call('mode','deny');await button('Refresh retention evidence');await seen('Current payable retention evidence unavailable.');
 assert.ok(!await has('SYN-RET-A'));assert.ok(!await has('THB Verified balance:'));
 await button('Refresh retention evidence');await seen('SYN-RET-A');
 await call('mode','hold');await button('Refresh retention evidence');await until(async()=>(await state()).pending,'Expected held retention read');
 await seen('Current payable retention evidence unavailable.');assert.ok(!await has('SYN-RET-A'));assert.ok(!await has('THB Verified balance:'));
 await select('Project','RET-B · Retention B');await seen('No retained Subcontract Certification amount exists for this Project.');
 await call('release');await idle();assert.ok(!await has('SYN-RET-A'));assert.ok(!await has('THB Verified balance:'));
 await call('mount','RETENTION_DENIED');await seen('Retention visibility requires finance.retention.view.');assert.ok(!await has('SYN-RET-A'));
 await call('mount','HR_ALLOCATION');await seen('Attendance allocation administration');
 await select('Sending Project','HR-SOURCE — Sending site');
 await select('Receiving Company','HR-B — Receiving company');
 await select('Receiving Project','HR-TARGET — Receiving site');
 await select('Select allocation','2026-12-01 — 2026-12-31 (Not revoked) · aaaaaaaa');
 await field('Authorization reference','SYNTHETIC-REFERENCE');
 await until(()=>call('locationOf','button','Revoke selected allocation'),'Expected enabled revoke for current scoped read');
 await call('mode','allocation-hold');await button('Refresh');
 await until(async()=>(await state()).pending,'Expected held allocation read');
 await until(async()=>await count('Revoke selected allocation')===0,'Refresh retained allocation mutation controls');
 assert.equal(await count('Create allocation'),0);assert.ok(!await has('aaaaaaaa'));
 await call('release');await idle();await seen('Select allocation');
 await until(()=>call('locationOf','button','Revoke selected allocation'),'Recovered allocation control not enabled');
 for(const mode of ['allocation-deny','allocation-mismatch']){
  await call('mode',mode);await button('Refresh');await seen('Request failed or access changed.');
  assert.equal(await count('Revoke selected allocation'),0);assert.equal(await count('Create allocation'),0);assert.ok(!await has('aaaaaaaa'));
  await button('Refresh');await idle();await seen('Select allocation');
  await until(()=>call('locationOf','button','Revoke selected allocation'),'Recovered allocation control not enabled');
 }
 const beforeDenied=(await state()).reads;
 await call('mount','HR_ALLOCATION_DENIED');await until(async()=>!await has('Attendance allocation administration'),'Unauthorized HR allocation panel visible');
 await idle();assert.equal((await state()).reads,beforeDenied);assert.equal(await count('Create allocation'),0);
 console.log('HR_ALLOCATION_CURRENT_READ_BROWSER_PASS: current scoped read, pending withdrawal, denied and mismatched recovery, no permission no request');
 await call('mount','REGISTER');await seen('Unapplied customer receipts');
 assert.equal(await call('locationOf','button','Find receipts'),null);
 await field('Receipt date from','2026-12-01');await field('Receipt date through','2026-12-07');
 await button('Find receipts');await seen('THB 90071992547408.91 unapplied');
 const csvLink=()=>evaluate("[...document.querySelectorAll('#root a')].find(a=>a.textContent==='Download receipt CSV')?.href ?? null");
 const csvUrl=new URL(await csvLink());
 assert.equal(csvUrl.pathname,'/api/v1/finance/projects/11111111-1111-4111-8111-111111111111/unapplied-customer-receipts/export');
 assert.equal(csvUrl.search,'?fromDate=2026-12-01&toDate=2026-12-07');
 await button('Open receipt RECEIPT-UNA-1');
 assert.deepEqual((await state()).opened.at(-1),{
  sectionKey:'payments', projectId:'11111111-1111-4111-8111-111111111111', recordId:'44444444-4444-4444-8444-444444444444',
 });
 for(const mode of ['malformed','deny']){
  await call('mode',mode);await button('Refresh receipts');await seen('Current unapplied receipts are unavailable.');
  assert.equal(await count('Open receipt RECEIPT-UNA-1'),0);
  assert.equal(await csvLink(),null);
  await button('Refresh receipts');await seen('THB 90071992547408.91 unapplied');
 }
 await field('Receipt date through','2026-12-06');
 await until(async()=>await count('Open receipt RECEIPT-UNA-1')===0,'Changed period retained receipt details');
 await call('mount','DOCUMENTS_A');await seen('SYN-PAYMENT-PROOF.pdf');
 assert.equal(await call('locationOf','select','Target type'),null);
 assert.equal(await count('Upload'),0);assert.equal(await count('Archive'),0);
 await button('Download');await seen('Unable to download this document.');
 await call('mode','deny');await button('Refresh documents');await seen('Unable to load documents for the selected target.');
 assert.equal(await count('Download'),0);assert.ok(!await has('SYN-PAYMENT-PROOF.pdf'));
 await button('Refresh documents');await seen('SYN-PAYMENT-PROOF.pdf');
 await call('mode','hold');await button('Refresh documents');
 await until(async()=>(await state()).pending,'Expected held documents request');
 await until(async()=>!await has('SYN-PAYMENT-PROOF.pdf'),'Active refresh retained payment documents');
 await call('mount','DOCUMENTS_B');await seen('No documents are linked to this target.');
 await call('release');await idle();
 assert.ok(!await has('SYN-PAYMENT-PROOF.pdf'));
 const facts=await state();assert.equal(facts.transportError,'');assert.equal(facts.writes,0);assert.deepEqual(dialogs,[]);
 console.log('FINANCE_PAYMENT_DOCUMENTS_BROWSER_PASS: fixed receipt target, read-only controls, withdrawal, denial and scope-switch isolation');
 console.log('FINANCE_UNAPPLIED_RECEIPTS_BROWSER_PASS: exact amounts, dated scope, source link, denial and stale detail suppression');
 console.log('FINANCE_INVOICE_ALLOCATION_FILTER_BROWSER_PASS: receipt and supplier states, whole-invoice totals preserved, denied read hidden');
 console.log('FINANCE_PAYMENT_RUN_HISTORY_BROWSER_PASS: actual React/MUI panel, Chromium, exact amount, decision state, drilldown, denied/malformed response, scope-switch race; synthetic transport only');
 }
}catch(e){console.error('FINANCE_PAYMENT_RUN_HISTORY_BROWSER_FAIL',String(e),stderr);throw e;}
finally{
 if(ws)ws.close();
 if(child&&child.exitCode===null){child.kill('SIGTERM');for(let i=0;i<30&&child.exitCode===null;i++)await sleep(100);if(child.exitCode===null)child.kill('SIGKILL');}
 await vite.close();await rm(temporary,{recursive:true,force:true});
}
