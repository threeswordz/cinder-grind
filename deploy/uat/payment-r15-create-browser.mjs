// Finance draft creation lifecycle: actual Chromium with wall-clock CDP pointer input.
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
const harness=await readFile(new URL('./payment-r15-create-browser-fixture.tsx',import.meta.url),'utf8');
const vite=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'payment-r15-create-browser-fixture',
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
const pending=new Map(),dialogs=[];
const allowedDialogs=new Set(['Discard the outstanding creation request? This does not undo a committed payment. Inspect recorded payments first.']);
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
 throw Error(label+' '+JSON.stringify(diagnostic));
}
async function click(kind,label,index=0){
 const point=await until(()=>call('locationOf',kind,label,index),'Missing clickable '+kind+' '+label+' #'+index);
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
  if(m.method==='Page.javascriptDialogOpening'){
   const text=m.params.message;dialogs.push(text);if(!allowedDialogs.has(text))dialogError='Unexpected dialog '+text;
   void send('Page.handleJavaScriptDialog',{accept:allowedDialogs.has(text)}).catch(e=>{dialogError=String(e);});
  }
 });
 await send('Page.enable');await send('Runtime.enable');await send('Page.navigate',{url});
 await until(()=>evaluate('Boolean(window.__financeRun)'),'Fixture did not mount',30000);
 const retry='Retry same draft creation',discard='Discard outstanding creation request',allocated='Create Allocated Draft Payment',ordinary='Create Draft Payment';
 const enabled=label=>call('buttonEnabled',label);
 const ready=label=>until(()=>enabled(label),'Button not enabled '+label);
 const gone=label=>until(async()=>await count(label)===0,'Button still present '+label);
 async function fill(label,value,index=0){await click('field',label,index);await send('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65,commands:['selectAll']});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65});await send('Input.insertText',{text:value});await until(async()=>await call('fieldValue',label,index)===value,'Field readback '+label);}
 const projectA='SYN-A · Alpha',projectB='SYN-B · Beta';
 async function mount(kind,newIdentity=false){await call('mount',kind,newIdentity);if(kind==='none')await seen('Payment access requires finance.payment.view.');else{await seen('Payments & Allocations');await idle();await until(async()=>await call('selectText','Project')===projectA,'Expected default Project A');}}
 async function prepare(amount,reference,target){await seen('New Payment');await idle();await select('Counterparty','Supplier · SYN-S · Supplier');await fill('Amount · THB',amount);await fill('Payment method','Transfer');await fill('Reference',reference);if(target)await select('Allocate entire draft amount to (optional)','SYN-INV · THB 500.00');await ready(target?allocated:ordinary);}
 await seen('New Payment');await idle();await prepare('11.02','R15-ORIGINAL',true);
 await call('mode','lost');await button(allocated);await seen('Synthetic response lost after commit');await ready(retry);await gone(allocated);
 let facts=await state();assert.equal(facts.requests.length,1);assert.equal(facts.commits.length,1);assert.equal(facts.commits[0].allocations,1);assert.equal(facts.requests[0].body.amount,'11.02');assert.equal(facts.requests[0].body.reference,'R15-ORIGINAL');assert.equal(facts.requests[0].body.targetType,'SUPPLIER_INVOICE');
 const first=facts.requests[0];
 const refresh='Refresh recorded payments';
 const unavailable='Current recorded payments unavailable';
 const refreshProject=async projectId=>{
  await idle();
  const previous=await state();
  await button(refresh);
  await until(async()=>(await state()).paymentReads.length>previous.paymentReads.length,'Expected recorded payment read');
  await idle();
  const current=await state();
  assert.deepEqual(current.paymentReads.slice(previous.paymentReads.length),[projectId]);
  assert.deepEqual(current.requests,previous.requests);
  assert.deepEqual(current.commits,previous.commits);
 };
 await call('duplicateRecordedPayment',true);
 await refreshProject(first.projectId);
 await seen(unavailable);
 assert.ok(!await has('SYN-PAY-1'));
 await ready(retry);
 await call('duplicateRecordedPayment',false);
 await refreshProject(first.projectId);
 await seen('SYN-PAY-1');
 assert.ok(!await has(unavailable));
 await ready(retry);
 await select('Project',projectB);await seen('New Payment');await gone(retry);assert.equal((await state()).requests.length,1);
 await select('Project',projectA);await ready(retry);await gone(ordinary);
 await mount('noedit');await seen('A draft creation request is outstanding');assert.equal(await enabled(retry),false);
 await mount('viewer');await gone(retry);await gone(discard);
 await mount('none');await gone(retry);assert.equal((await state()).requests.length,1);
 await call('hideOptions',true);await mount('maker');await ready(retry);
 await call('mode','deny');await button(retry);await seen('Synthetic permission denied');await ready(retry);
 await call('mode','wrong');await button(retry);await seen('PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH');await ready(retry);
 await call('mode','hold');await button(retry);await until(async()=>(await state()).pending,'Expected held request');await until(async()=>!await enabled(retry),'Concurrent retry not disabled');assert.equal(await enabled(discard),false);
 assert.equal((await state()).requests.length,4);await call('release');await gone(retry);await idle();await seen('SYN-PAY-1');await seen('SYN-INV · REF · THB 11.02');
 facts=await state();assert.equal(facts.commits.length,1);assert.deepEqual(facts.requests,Array.from({length:4},()=>first));
 // New correction uses the same mounted Finance workspace and real Chromium.
 const correctionRetry='Retry same allocation correction',correctionDiscard='Discard outstanding correction';
 await ready('Correct amount');await button('Correct amount');
 await fill('Correct allocation amount','10.02');await call('mode','lost');await button('Save correction');
 await seen('Synthetic correction response lost after commit');await ready(correctionRetry);
 const firstCorrection=(await state()).correctionRequests[0];
 assert.equal(firstCorrection.body.amount,'10.02');assert.equal((await state()).correctionCount,1);
 assert.equal(await enabled('Remove'),false);
 // The immutable original row is absent after the canonical read, yet replay
 // must retain its original identity and action key across the remount.
 await button('Refresh payment');await idle();await seen('SYN-INV · REF · THB 10.02');await ready(correctionRetry);
 await select('Project',projectB);await gone(correctionRetry);
 await select('Project',projectA);await idle();await ready(correctionRetry);
 await mount('viewer');await gone(correctionRetry);await gone(correctionDiscard);
 await mount('maker');await ready(correctionRetry);
 await call('mode','deny');await button(correctionRetry);await seen('Synthetic correction denied');await ready(correctionRetry);
 await call('mode','wrong');await button(correctionRetry);await seen('PAYMENT_ALLOCATION_CORRECTION_RECEIPT_INVALID');await ready(correctionRetry);
 await call('mode','hold');await button(correctionRetry);await until(async()=>(await state()).pending,'Expected held correction');
 await until(async()=>!await enabled(correctionRetry),'Concurrent correction retry enabled');
 assert.equal(await enabled(correctionDiscard),false);await call('release');await gone(correctionRetry);await idle();
 await seen('SYN-INV · REF · THB 10.02');await ready('Correct amount');
 facts=await state();assert.equal(facts.correctionCount,1);assert.deepEqual(facts.correctionRequests,Array.from({length:4},()=>firstCorrection));
 console.log('PAYMENT_ALLOCATION_CORRECTION_RECOVERY_BROWSER_PASS: immutable exact correction replay after lost response, refreshed allocation, remount, permission withdrawal, wrong receipt and in-flight denial');
 // Verify draft header requires current review evidence and rejects a stale write.
 const headerSave='Save Draft Header',headerRefresh='Refresh draft header',pid=facts.commits[0].id;
 await seen('Draft header');await seen('Current payment review evidence is unavailable');
 assert.equal(await enabled(headerSave),false);
 await call('setHeaderPin',pid,'first');await button(headerRefresh);await idle();await ready(headerSave);
 // Reference appears once in the creation form and once in the draft editor.
 await fill('Reference','HEADER-STALE',1);await call('setHeaderPin',pid,'next');
 await button(headerSave);await seen('Synthetic stale draft header');
 let headerFacts=await state();assert.equal(headerFacts.headerRequests.length,1);assert.equal(headerFacts.headerRequests[0].body.expectedReviewPin,'a'.repeat(64));
 await button(headerRefresh);await idle();await ready(headerSave);
 await until(async()=>await call('fieldValue','Reference',1)==='R15-ORIGINAL','Refreshed canonical draft reference');
 await fill('Reference','HEADER-REVIEWED',1);await button(headerSave);await idle();
 await until(async()=>await call('fieldValue','Reference',1)==='HEADER-REVIEWED','Updated draft reference');
 headerFacts=await state();assert.equal(headerFacts.headerRequests.length,2);assert.equal(headerFacts.headerRequests[1].body.expectedReviewPin,'b'.repeat(64));assert.equal(headerFacts.headerRequests[1].body.reference,'HEADER-REVIEWED');
 console.log('PAYMENT_DRAFT_HEADER_REVIEW_BROWSER_PASS: missing evidence denial, stale pin rejection, explicit refresh and reviewed edit');
 // Existing add/remove recovery is exercised through real pointer input.
 const allocationRetry='Retry same allocation request',allocationRefresh='Refresh allocations',allocationDiscard='Discard outstanding allocation request';
 await call('hideOptions',false);await button(headerRefresh);await idle();await ready('Remove');
 await call('mode','lost');await button('Remove');await seen('Synthetic allocation response lost after commit');await ready(allocationRetry);
 const firstRemoval=(await state()).allocationRequests[0];assert.equal(firstRemoval.kind,'REMOVE');assert.ok(firstRemoval.allocationId);
 await button(allocationRefresh);await idle();await seen('No allocations.');await ready(allocationRetry);
 assert.equal(await enabled('Add Allocation'),false);assert.equal(await enabled(headerSave),false);
 await call('mode','wrong');await button(allocationRetry);await seen('PAYMENT_ALLOCATION_COMMAND_RECEIPT_INVALID');await ready(allocationRetry);
 await button(allocationRetry);await gone(allocationRetry);await idle();
 let allocationFacts=await state();assert.equal(allocationFacts.allocationCommandCount,1);assert.deepEqual(allocationFacts.allocationRequests,[firstRemoval,firstRemoval,firstRemoval]);
 await select('Allocation target','SYN-INV · REF · THB 500.00');await fill('Allocation amount','5.02');await ready('Add Allocation');
 await call('mode','lost');await button('Add Allocation');await seen('Synthetic allocation response lost after commit');await ready(allocationRetry);
 const firstAddition=(await state()).allocationRequests[3];assert.equal(firstAddition.kind,'ADD');assert.equal(firstAddition.body.amount,'5.02');
 await button(allocationRefresh);await idle();await seen('SYN-INV · REF · THB 5.02');await ready(allocationRetry);
 await select('Project',projectB);await gone(allocationRetry);
 await select('Project',projectA);await idle();await ready(allocationRetry);
 await mount('viewer');await gone(allocationRetry);await gone(allocationDiscard);
 await mount('maker');await ready(allocationRetry);
 await call('mode','hold');await button(allocationRetry);await until(async()=>(await state()).pending,'Expected held allocation replay');
 await until(async()=>!await enabled(allocationRetry),'Concurrent allocation retry enabled');assert.equal(await enabled(allocationDiscard),false);
 await call('release');await gone(allocationRetry);await idle();await seen('SYN-INV · REF · THB 5.02');
 allocationFacts=await state();assert.equal(allocationFacts.allocationCommandCount,2);assert.deepEqual(allocationFacts.allocationRequests.slice(3),[firstAddition,firstAddition]);
 console.log('PAYMENT_ALLOCATION_ADD_REMOVE_RECOVERY_BROWSER_PASS: exact remove/add replay after response loss, canonical refresh, wrong receipt, permission withdrawal and in-flight denial');
 const cancel='Cancel Approved Payment',cancelRetry='Retry same cancellation';
 await call('approveForCancellation',pid);await button(headerRefresh);await idle();await seen('APPROVED');
 await fill('Cancellation reason','Synthetic duplicate payment');await ready(cancel);
 await call('mode','lost');await button(cancel);await seen('Synthetic cancellation response lost after commit');await ready(cancelRetry);
 const firstCancellation=(await state()).cancellationRequests[0];
 assert.equal(firstCancellation.body.expectedReviewPin,'c'.repeat(64));
 await button('Refresh cancellation status');await idle();await seen('CANCELLED');await ready(cancelRetry);
 await mount('viewer');await gone(cancelRetry);
 await mount('maker');await ready(cancelRetry);
 await call('mode','wrong');await button(cancelRetry);await seen('The response did not confirm this cancellation.');await ready(cancelRetry);
 await button(cancelRetry);await gone(cancelRetry);await idle();
 const cancellationFacts=await state();
 assert.equal(cancellationFacts.cancellationCount,1);
 assert.deepEqual(cancellationFacts.cancellationRequests,[firstCancellation,firstCancellation,firstCancellation]);
 console.log('PAYMENT_CANCELLATION_RECOVERY_BROWSER_PASS: reviewed cancellation receipt after response loss, persisted cancelled state, remount and withdrawn authority');
 await call('hideOptions',false);await select('Project',projectB);await idle();await prepare('22.03','R15-DISCARD',false);
 await call('mode','lost');await button(ordinary);await seen('Synthetic response lost after commit');await ready(discard);await button(discard);await gone(retry);await seen('New Payment');
 facts=await state();assert.equal(facts.requests.length,5);assert.equal(facts.commits.length,2);assert.notEqual(facts.requests[4].body.createKey,first.body.createKey);assert.equal(facts.requests[4].projectId,'33333333-3333-4333-8333-333333333333');assert.deepEqual(dialogs,['Discard the outstanding creation request? This does not undo a committed payment. Inspect recorded payments first.']);
 // Leave a second unresolved command, then replace authenticated workspace.
 await prepare('33.04','R15-ISOLATION',false);await call('mode','lost');await button(ordinary);await ready(retry);assert.equal((await state()).requests.length,6);
 await mount('maker',true);await gone(retry);await seen('New Payment');assert.ok(!await has('SYN-PAY-1'));facts=await state();assert.equal(facts.requests.length,6);assert.equal(facts.commits.length,3);assert.equal(facts.transportError,'');
 // Exercise the actual split creation form and lost-response custody.
 await call('splitSources',true);await mount('maker',true);
 await prepare('9.03','SPLIT-DRAFT',false);
 await button('Split draft across sources');
 const split='Create Split Allocated Draft Payment';
 await select('Source 1','SYN-INV-2 · THB 500.00');
 await fill('Allocation 1 · THB','5.02');
 await select('Source 2','SYN-INV · THB 500.00');
 await fill('Allocation 2 · THB','4.00');
 assert.equal(await enabled(split),false);
 await fill('Allocation 2 · THB','4.01');await ready(split);
 await call('mode','lost');await button(split);await seen('Synthetic response lost after commit');await ready(retry);
 const splitLost=await state();assert.equal(splitLost.requests.length,7);
 assert.equal(splitLost.commits.at(-1).allocations,2);
 await mount('noedit');assert.equal(await enabled(retry),false);
 await mount('maker');await ready(retry);await button(retry);await gone(retry);await idle();
 const splitDone=await state();assert.equal(splitDone.commits.length,4);assert.equal(splitDone.requests.length,8);
 assert.deepEqual(splitDone.requests.at(-1),splitLost.requests.at(-1));
 assert.equal(splitDone.transportError,'');
 console.log('ACC04_SPLIT_PAYMENT_DRAFT_BROWSER_PASS: exact multi-source allocation and immutable retry');
 console.log('PAYMENT_R16_SCOPED_RECORDED_REFRESH_BROWSER_PASS: duplicate census held and exact Project read recovered the committed draft without another write');
 console.log('PAYMENT_R15_CREATE_BROWSER_PASS: actual PaymentFinanceWorkspace Chromium pointer/keyboard events, scoped immutable allocated replay, denial, mismatched receipt, in-flight guard, explicit discard and identity replacement; synthetic transport only');
}catch(e){console.error('PAYMENT_R15_CREATE_BROWSER_FAIL',String(e),stderr);throw e;}
finally{
 if(ws)ws.close();
 if(child&&child.exitCode===null){child.kill('SIGTERM');for(let i=0;i<30&&child.exitCode===null;i++)await sleep(100);if(child.exitCode===null)child.kill('SIGKILL');}
 await vite.close();await rm(temporary,{recursive:true,force:true});
}
