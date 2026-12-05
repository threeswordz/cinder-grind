// Real Chromium with wall-clock CDP pointer input; no SSR or virtual-time dump-dom.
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
assert.ok(chrome,'Actual Chromium required for ACC01 browser proof');
const temporary=await mkdtemp(path.join(os.tmpdir(),'erp-acc01-browser-'));
const harness=await readFile(new URL('./acc08-movement-browser-fixture.tsx',import.meta.url),'utf8');
const vite=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'acc01-synthetic-browser-fixture',
 configureServer(server){server.middlewares.use((req,res,next)=>{
  if(req.url!=='/__acc01-synthetic')return next();
  res.setHeader('Content-Type','text/html');
  res.end('<!doctype html><html><body><div id="root"></div><script type="module" src="/__acc01-synthetic.tsx"></script></body></html>');
 });},
 resolveId(id){if(id==='/__acc01-synthetic.tsx')return '\0acc01-synthetic.tsx';},
 async load(id){if(id==='\0acc01-synthetic.tsx')return transformWithOxc(harness,path.join(root,'__acc01-synthetic.tsx'),{lang:'tsx',jsx:{runtime:'automatic'}});}
}]});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let child,ws,stderr='',seq=0,dialogError='';
const pending=new Map(),dialogs=[];
const allowedDialogs=new Set(['Register the immutable synthetic mapping?','Post this exact synthetic draft version?','Create a linked synthetic reversal?','Permanently lock this synthetic period?']);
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
const call=(name,...args)=>evaluate('window.__acc01.'+name+'(...'+JSON.stringify(args)+')');
async function until(fn,label,ms=15000){
 const end=Date.now()+ms;
 while(Date.now()<end){
  if(dialogError)throw Error(dialogError);
  const v=await fn();if(v)return v;
  await sleep(80);
 }
 const diagnostic=await evaluate('window.__acc01?.diagnostics()').catch(()=>null);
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
 await evaluate('window.__acc01.activeLabel='+JSON.stringify(label)+';window.__acc01.activeIndex='+index);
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
const periodLabel='2026-11-01 – 2026-11-30 / Open';
async function mount(kind){await call('mount',kind);if(kind==='foreign')await seen('Accounting scope unavailable.');else if(kind==='none')await until(async()=>!(await call('text')),'No-view actor still sees accounting');else{await seen('Chart of accounts');await idle();}}
async function openPeriod(){await select('Fiscal period',periodLabel);await seen('Period trial balance');await idle();}
async function amountPair(value){await field('THB amount',value,0);await field('THB amount',value,1);}
async function preview(value){await button('Preview balance');await seen('Debit THB '+value+' / Credit THB '+value);await idle();}
try{
 await vite.listen();
 const address=vite.httpServer.address();assert.ok(address&&typeof address==='object');
 const url='http://127.0.0.1:'+address.port+'/__acc01-synthetic';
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
 await until(()=>evaluate('Boolean(window.__acc01)'),'Fixture did not mount',30000);
 await seen('Chart of accounts');await idle();


 const checkLabel='Check close observations',lockLabel='Lock period';
 const enabled=label=>call('buttonEnabled',label);
 const disabled=label=>until(async()=>!await enabled(label),'Expected disabled '+label);
 const checkReady=()=>until(()=>enabled(checkLabel),'Close check unavailable');
 await openPeriod();await checkReady();await button(checkLabel);await idle();await seen('Sealed journals: 1');
 assert.equal(await count(lockLabel),0,'Viewer has lock control');
 assert.equal((await state()).writes,0);
 await mount('closer');await openPeriod();await checkReady();
 await call('journalMismatch',true);await button('Refresh');await idle();
 await seen('Period records unavailable.');await disabled(checkLabel);await disabled(lockLabel);
 await call('journalMismatch',false);await button('Refresh');await idle();await checkReady();
 await call('closeMode','deny');await button(checkLabel);await idle();await seen('Close observations unavailable.');await disabled(lockLabel);
 assert.equal((await state()).writes,0);
 await call('closeMode','mismatch');await button(checkLabel);await idle();await seen('Close observations unavailable.');await disabled(lockLabel);
 await call('closeMode','normal');await button(checkLabel);await idle();await seen('Sealed journals: 1');
 await until(()=>enabled(lockLabel),'Reviewed lock unavailable');
 await sleep(30);await button('Refresh');await idle();await disabled(lockLabel);
 await checkReady();await button(checkLabel);await idle();await seen('Sealed journals: 1');
 await call('closeMode','lose-lock-response');await button(lockLabel);await idle();
 await until(async()=>(await state()).closedAt!==null&&await count(lockLabel)===0,'Synthetic lock readback unavailable');
 await seen('Command or refresh failed.');
 await until(()=>enabled('Retry same command'),'Lost-response retry unavailable');
 assert.equal((await state()).lockCommits,1);
 await call('closeMode','wrong-lock-receipt');await button('Retry same command');await idle();
 await until(async()=>(await state()).writes===2&&await enabled('Retry same command'),'Wrong receipt must retain retry');
 assert.ok(!await has('Recorded in synthetic scope.'));
 await call('closeMode','normal');await button('Retry same command');await idle();await seen('Recorded in synthetic scope.');
 await until(async()=>await count('Retry same command')===0,'Confirmed lock must clear retry');
 const facts=await state();assert.equal(facts.transportError,'');assert.equal(facts.writes,3);assert.equal(facts.lockCommits,1);
 assert.deepEqual(facts.lockBodies,Array.from({length:3},()=>({expectedEvidenceFingerprint:'a'.repeat(64)})));
 assert.deepEqual(dialogs,['Permanently lock this synthetic period?']);
 await mount('foreign');assert.equal(await count(checkLabel),0);assert.equal(await count(lockLabel),0);
 await mount('none');assert.equal(await count(checkLabel),0);assert.equal(await count(lockLabel),0);
 console.log('ACC08_CLOSE_BROWSER_R12_PASS: actual React/MUI over synthetic transport; consistent sealed source, mismatch/denial/stale review, exact reviewed lock request, lost response, foreign receipt held, exact replay and scope negatives; no DB or actual financial close');
}catch(e){console.error('ACC08_CLOSE_BROWSER_R12_FAIL',String(e),stderr);throw e;}
finally{
 if(ws)ws.close();
 if(child&&child.exitCode===null){child.kill('SIGTERM');for(let i=0;i<30&&child.exitCode===null;i++)await sleep(100);if(child.exitCode===null)child.kill('SIGKILL');}
 await vite.close();await rm(temporary,{recursive:true,force:true});
}
