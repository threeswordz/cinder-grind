// Supplier and client invoice workflow recovery: actual Chromium with wall-clock CDP pointer input.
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
assert.ok(chrome,'Actual Chromium required for invoice workflow browser proof');
const temporary=await mkdtemp(path.join(os.tmpdir(),'erp-invoice-recovery-browser-'));
const harness=await readFile(new URL('./invoice-workflow-recovery-browser-fixture.tsx',import.meta.url),'utf8');
const vite=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'invoice-workflow-recovery-browser-fixture',
 configureServer(server){server.middlewares.use((req,res,next)=>{
  if(req.url!=='/__invoiceRecovery-synthetic')return next();
  res.setHeader('Content-Type','text/html');
  res.end('<!doctype html><html><body><div id="root"></div><script type="module" src="/__invoiceRecovery-synthetic.tsx"></script></body></html>');
 });},
 resolveId(id){if(id==='/__invoiceRecovery-synthetic.tsx')return '\0invoice-workflow-recovery.tsx';},
 async load(id){if(id==='\0invoice-workflow-recovery.tsx')return transformWithOxc(harness,path.join(root,'__invoiceRecovery-synthetic.tsx'),{lang:'tsx',jsx:{runtime:'automatic'}});}
}]});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let child,ws,stderr='',seq=0,dialogError='';
const pending=new Map(),dialogs=[];
const allowedDialogs=new Set(['Discard the outstanding invoice request? A recorded invoice action will remain in effect.']);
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
const has=async text=>(await call('text')).includes(text);
const seen=text=>until(()=>has(text),'Missing rendered '+text);
const state=()=>call('state');
const idle=()=>until(async()=>{const d=await call('diagnostics');if(d.transportError)throw Error(d.transportError);return d.renderedMount&&d.queries.some(q=>q.status==='success')&&d.queries.every(q=>q.fetch==='idle');},'Current mount and queries did not settle');
const count=label=>call('buttonCount',label);
try{
 await vite.listen();
 const address=vite.httpServer.address();assert.ok(address&&typeof address==='object');
 const url='http://127.0.0.1:'+address.port+'/__invoiceRecovery-synthetic';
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
 const retry='Retry original invoice action',refresh='Refresh invoice status',discard='Discard outstanding invoice request';
 const enabled=label=>call('buttonEnabled',label);
 const ready=label=>until(()=>enabled(label),'Button not enabled '+label);
 const gone=label=>until(async()=>await count(label)===0,'Button still present '+label);
 for(const kind of ['supplier','client'])for(const action of ['submit','approve','reject']){
  await call('start',kind,action);
  await seen(kind==='supplier'?'Finance · Supplier Invoices':'Finance · Client Invoices & AP/AR');
  const original=action==='submit'?(kind==='supplier'?'Submit for Approval':'Submit'):action==='approve'?'Approve':'Reject';
  const save=kind==='supplier'?'Save Invoice Header':'Save header';
  await ready(original);await idle();
  await call('mode','lost');await button(original);await seen('Synthetic invoice response lost after commit');await ready(retry);
  assert.equal(await enabled(save),false);
  let facts=await state();assert.equal(facts.requests.length,1);assert.equal(facts.commits,1);
  const first=facts.requests[0];assert.equal(first.kind,kind);assert.equal(first.action,action);assert.equal(first.body.expectedReviewPin,'a'.repeat(64));assert.ok(first.body.actionKey);
  if(action==='submit'){assert.equal(first.body.workflowCode,'SYN-WF');await call('advance');}
  else assert.equal(first.body.comment,null);
  const readsBefore=(await state()).projectReads;
  await button(refresh);await until(async()=>(await state()).projectReads>readsBefore,'Refresh did not recheck Project access');await idle();await seen(action==='reject'?'REJECTED':'APPROVED');await ready(retry);
  assert.deepEqual((await state()).requests,[first]);
  await select('Project','SYN-B · Beta');await idle();await gone(retry);
  await select('Project','SYN-A · Alpha');await idle();await ready(retry);
  await call('remount',false);await until(async()=>await call('renderedAuthority')===false,'Permission remount incomplete');await idle();await seen('An invoice action is unconfirmed');assert.equal(await enabled(retry),false);
  await call('remount',true);await idle();await ready(retry);assert.equal((await state()).requests.length,1);
  await call('mode','wrong');await button(retry);await seen('The response did not confirm this invoice request');await ready(retry);
  await call('mode','hold');await button(retry);await until(async()=>(await state()).pending,'Expected held invoice replay');
  await until(async()=>!await enabled(retry),'Concurrent retry enabled');assert.equal(await enabled(discard),false);
  await call('release');await gone(retry);await idle();
  facts=await state();assert.equal(facts.commits,1);assert.deepEqual(facts.requests,[first,first,first]);assert.equal(facts.transportError,'');
  console.log('INVOICE_WORKFLOW_RECOVERY_BROWSER_PASS '+kind+' '+action);
 }

 // Re-resolve the visible creation control and dispatch only actual pointer
 // events. A layout change between scroll/hit-test and dispatch can move
 // the target; never insert text unless the exact current input has focus.
 const focusInput=async label=>{
  for(let attempt=0;attempt<3;attempt++){
   await click('input',label);
   const end=Date.now()+750;
   while(Date.now()<end){
    if(await call('inputFocused',label))return;
    await sleep(80);
   }
  }
  throw Error(label+' did not receive pointer focus '+JSON.stringify(await call('diagnostics')));
 };
 const createWithLostResponse=async()=>{
  await call('start','client','create');
  await idle();
  await seen('Create Draft Client Invoice');
  await focusInput('Line 1 description');
  await send('Input.insertText',{text:'New client draft'});
  await until(async()=>await call('inputValue','Line 1 description')==='New client draft','Description input readback mismatch');
  await focusInput('Line 1 amount');
  await send('Input.insertText',{text:'37.25'});
  await until(async()=>await call('inputValue','Line 1 amount')==='37.25','Amount input readback mismatch');
  await call('mode','lost');
  await button('Create Draft');
  await seen('Synthetic invoice creation response lost after commit');
 };
 await createWithLostResponse();
 const retryCreate='Retry original invoice creation';
 const checkCreate='Check original invoice creation';
 const discardCreate='Discard outstanding invoice creation';
 await ready(retryCreate);
 const firstCreate=(await state()).requests[0];
 assert.ok(firstCreate.body.createKey);
 await gone('Create Draft');
 await select('Project','SYN-B · Beta');
 await gone(retryCreate);
 await select('Project','SYN-A · Alpha');
 await ready(retryCreate);
 await call('remount',false);
 await until(async()=>await call('renderedAuthority')===false,'Create permission remount incomplete');
 await seen('A Client Invoice creation request is unconfirmed');
 assert.equal(await enabled(retryCreate),false);
 assert.equal(await enabled(checkCreate),false);
 await call('remount',true);
 await ready(retryCreate);
 assert.deepEqual((await state()).requests,[firstCreate]);
 await call('mode','wrong');
 await button(retryCreate);
 await seen('The response did not confirm this Client Invoice creation');
 await ready(retryCreate);
 await call('mode','hold');
 await button(retryCreate);
 await until(async()=>(await state()).pending,'Expected held invoice creation replay');
 assert.equal(await enabled(retryCreate),false);
 assert.equal(await enabled(discardCreate),false);
 await call('release');
 await gone(retryCreate);
 await idle();
 await seen('SYN-NEW');
 const createFacts=await state();
 assert.equal(createFacts.commits,1);
 assert.deepEqual(createFacts.requests,[firstCreate,firstCreate,firstCreate]);
 assert.equal(createFacts.transportError,'');
 await createWithLostResponse();
 const originalCheck=(await state()).requests[0];
 await call('mode','missing');
 await button(checkCreate);
 await seen('The original creation is still unconfirmed');
 await ready(retryCreate);
 await call('mode','wrong');
 await button(checkCreate);
 await seen('The response did not confirm this Client Invoice creation');
 await ready(checkCreate);
 await button(checkCreate);
 await gone(checkCreate);
 await idle();
 await seen('SYN-NEW');
 const checkFacts=await state();
 assert.equal(checkFacts.commits,1);
 assert.deepEqual(checkFacts.requests,[originalCheck]);
 assert.equal(checkFacts.transportError,'');
 console.log('INVOICE_WORKFLOW_RECOVERY_BROWSER_PASS client create');
 assert.deepEqual(dialogs,[]);
}catch(e){console.error('INVOICE_WORKFLOW_RECOVERY_BROWSER_FAIL',String(e),stderr);throw e;}
finally{
 if(ws)ws.close();
 if(child&&child.exitCode===null){child.kill('SIGTERM');for(let i=0;i<30&&child.exitCode===null;i++)await sleep(100);if(child.exitCode===null)child.kill('SIGKILL');}
 await vite.close();await rm(temporary,{recursive:true,force:true});
}
