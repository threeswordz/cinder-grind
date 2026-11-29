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
const chrome=['google-chrome','chromium','chromium-browser'].find(bin=>spawnSync(bin,['--version'],{stdio:'ignore'}).status===0);
assert.ok(chrome,'Actual Chromium required for ACC01 browser proof');
const temporary=await mkdtemp(path.join(os.tmpdir(),'erp-acc01-browser-'));
const harness=await readFile(new URL('./acc01-synthetic-browser-fixture.tsx',import.meta.url),'utf8');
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

 await field('Synthetic account code','SYN-DEBIT');await field('Account name','Synthetic debit');await button('Create synthetic account');await seen('SYN-DEBIT — Synthetic debit / ASSET');await idle();
 await field('Synthetic account code','SYN-CREDIT');await field('Account name','Synthetic credit');await select('Account type','EQUITY');await button('Create synthetic account');await seen('SYN-CREDIT — Synthetic credit / EQUITY');await idle();
 await field('Start date','2026-11-01');await field('End date','2026-11-30');await button('Create period');await until(async()=>(await state()).periods.length===1,'Period not created');await idle();
 // Mapping rows preserve server account order in this synthetic transport.
 await button('Debit',0);await button('Credit',1);await button('Register mapping');await seen('Debit: SYN-DEBIT');await seen('Credit: SYN-CREDIT');await idle();
 await openPeriod();
 await button('New synthetic draft');await field('Posting date','2026-11-20');
 await select('Account','SYN-DEBIT — Synthetic debit',0);await select('Account','SYN-CREDIT — Synthetic credit',1);await select('Project','SYN-PROJECT — Synthetic project',0);await amountPair('10.01');
 await button('Preview balance');await seen('Command or refresh failed.');assert.equal((await state()).drafts.length,0,'Malformed response saved a draft');
 await button('Retry same command');await seen('Debit THB 10.01 / Credit THB 10.01');await idle();
 const tries=(await state()).commands.filter(c=>c.route==='/preview');assert.equal(tries.length,2);assert.deepEqual(tries[0].body,tries[1].body,'Malformed-envelope retry changed command identity');
 await button('Save immutable draft version');await seen('Draft v1 — 2026-11-20');await idle();
 assert.deepEqual(await call('table'),[],'Draft affected posted trial balance');
 assert.equal(await count('Post synthetic draft'),0,'Maker sees posting control');
 await button('Create revised draft');await amountPair('11.02');await preview('11.02');await button('Save immutable draft version');await seen('Draft v2 — 2026-11-20');await idle();
 let facts=await state();assert.equal(facts.drafts.length,2);assert.equal(facts.drafts[0].lines[0].amount,'10.01');assert.equal(facts.drafts[1].lines[0].amount,'11.02');assert.ok(facts.drafts.every(d=>d.lines[0].projectId===facts.drafts[0].lines[0].projectId&&d.lines[0].projectId!==null&&d.lines[1].projectId===null));assert.equal(facts.drafts[0].sourceEventKey,facts.drafts[1].sourceEventKey);assert.deepEqual(await call('table'),[]);
 const key=facts.drafts[1].sourceEventKey;
 await mount('poster');await openPeriod();assert.equal(await count('Create synthetic account'),0);assert.equal(await count('New synthetic draft'),0);
 await button(key+' / v1 / Draft');await seen('Draft v1 —');assert.equal(await count('Post synthetic draft'),0,'Stale draft exposed post control');
 await button(key+' / v2 / Draft');await seen('Draft v2 —');await button('Post synthetic draft');
 await until(async()=> (await call('table')).some(r=>r[0]==='SYN-DEBIT'&&r[3]==='11.02'),'Posted debit not tied to trial balance');await idle();
 assert.deepEqual((await call('table')).sort(),[['SYN-CREDIT','0.00','11.02','-11.02'],['SYN-DEBIT','11.02','0.00','11.02']]);
 facts=await state();assert.equal(facts.journals.length,1);assert.equal(facts.journals[0].draftRevisionId,facts.drafts[1].id);
 await button('2026-11-20 — '+key);await seen('Posted journal — '+key);await seen('SYN-DEBIT — Synthetic debit / DEBIT / THB 11.02');
 await select('Reversal period','2026-11-01 – 2026-11-30');await field('Reversal date','2026-11-21');await button('Reverse synthetic journal');
 await until(async()=>{const rows=await call('table');return rows.length===2&&rows.every(r=>r[1]==='11.02'&&r[2]==='11.02'&&r[3]==='0.00');},'Reversal failed exact zero-net tie-out');
 facts=await state();assert.equal(facts.journals.length,2);assert.equal(facts.journals[1].reversesJournalId,facts.journals[0].id);assert.deepEqual(facts.journals[1].lines.map(l=>l.projectId),facts.journals[0].lines.map(l=>l.projectId));
 await button('Open reversal '+facts.journals[1].sourceEventKey);await seen('Posted journal — '+facts.journals[1].sourceEventKey);await seen('Reverses '+facts.journals[0].id);
 await mount('maker');await openPeriod();await button('Lock period');await until(async()=>Boolean((await state()).periods[0].closedAt),'Lock not recorded');await idle();
 await until(async()=>!(await count('New synthetic draft'))&&!(await count('Lock period')),'Locked period still exposes mutation controls');
 await mount('viewer');await select('Fiscal period','2026-11-01 – 2026-11-30 / Locked');await seen('Period trial balance');
 for(const label of ['Create synthetic account','Create period','Register mapping','New synthetic draft','Post synthetic draft','Reverse synthetic journal','Lock period'])assert.equal(await count(label),0,'Read-only actor sees '+label);
 await call('malformedRead',true);await button('Refresh');await seen('Accounting scope unavailable.');assert.ok(!await has('SYN-DEBIT'),'Malformed GET retained prior account rows');
 await call('malformedRead',false);await button('Refresh');await seen('Chart of accounts');
 await call('mount','viewer','th');await seen('ผังบัญชี');await select('รอบบัญชี','2026-11-01 – 2026-11-30 / ล็อกแล้ว');await seen('งบทดลองของรอบบัญชี (เฉพาะรายการที่ลงบัญชีแล้ว) — THB');
 assert.deepEqual((await call('table')).sort(),[['SYN-CREDIT','11.02','11.02','0.00'],['SYN-DEBIT','11.02','11.02','0.00']]);
 await call('mount','viewer','zh-TW');await seen('會計科目表');await select('會計期間','2026-11-01 – 2026-11-30 / 已鎖定');await seen('期間試算表（僅已過帳分錄）— THB');
 assert.deepEqual((await call('table')).sort(),[['SYN-CREDIT','11.02','11.02','0.00'],['SYN-DEBIT','11.02','11.02','0.00']]);
 await mount('foreign');assert.ok(!await has('SYN-DEBIT'),'Foreign scope exposed prior company rows');
 await mount('none');
 facts=await state();assert.equal(facts.transportError,'');assert.equal(facts.journals.length,2);assert.deepEqual(dialogs,['Register the immutable synthetic mapping?','Post this exact synthetic draft version?','Create a linked synthetic reversal?','Permanently lock this synthetic period?']);
 console.log('ACC01_SYNTHETIC_BROWSER_PASS: real Chromium + React/MUI controls, synthetic transport only; chart/period/mapping, malformed envelope/retry, versioned draft/post/reversal, exact THB trial balance, scoped denial; no native HTTP/database or human UAT claim');
}catch(e){console.error('ACC01_SYNTHETIC_BROWSER_FAIL',String(e),stderr);throw e;}
finally{
 if(ws)ws.close();
 if(child&&child.exitCode===null){child.kill('SIGTERM');for(let i=0;i<30&&child.exitCode===null;i++)await sleep(100);if(child.exitCode===null)child.kill('SIGKILL');}
 await vite.close();await rm(temporary,{recursive:true,force:true});
}
