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
// Virtual TSX is not an HTML scan entry. Include the generated JSX runtimes
// before navigation to prevent optimizer-triggered reloads during user input.
const vite=await createServer({root,configFile:false,optimizeDeps:{include:['react','react-dom','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','@tanstack/react-query','@mui/material','@emotion/react','@emotion/styled','zod']},server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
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


 const label='Export synthetic movement CSV';
 await openPeriod();
 await seen('Period movements only; not an opening or closing balance.');
 assert.deepEqual((await call('table')).sort(),[['SYN-CREDIT — Synthetic credit / EQUITY','0.00','11.02','-11.02'],['SYN-DEBIT — Synthetic debit / ASSET','11.02','0.00','11.02'],['Total','11.02','11.02','0.00']].sort());
 await button(label);
 await until(async()=>(await call('state')).downloads.length===1,'Fresh export did not reach Blob download');
 let facts=await call('state');
 assert.equal(facts.downloads[0].filename,'synthetic-period-movements-2026-11-01-2026-11-30.csv');
 assert.ok(facts.downloads[0].csv.includes('PERIOD_MOVEMENTS_ONLY')&&facts.downloads[0].csv.includes('11.02,0.00,11.02')&&facts.downloads[0].csv.includes('0.00,11.02,-11.02'));
 assert.ok(facts.reportReads>=2,'Export must issue fresh read, not use cached report');
 await call('mode','deny');await button(label);await seen('Movement export unavailable.');
 assert.equal((await call('state')).downloads.length,1,'Denied export produced download');
 await call('mode','malformed');await button(label);await seen('Movement export unavailable.');
 await until(async()=>(await call('state')).reportReads>=4&&await call('locationOf','button',label),'Malformed fresh export not settled');
 assert.equal((await call('state')).downloads.length,1,'Malformed export produced download');
 await call('mode','hold');await button(label);
 await until(async()=>(await call('state')).pending,'Export did not enter the permission race');
 await call('denyMaster',true);await button('Refresh');
 await seen('Accounting scope unavailable.');
 await call('denyMaster',false);await button('Refresh');
 await seen('Period movements only; not an opening or closing balance.');
 await idle();await call('release');
 await seen('Movement export unavailable.');
 assert.equal((await call('state')).downloads.length,1,'Reauthorization did not discard an earlier pending export');
 await call('mode','hold');await button(label);
 await until(async()=>(await call('state')).pending,'Held response not entered');
 await mount('none');await call('release');await sleep(150);
 assert.equal((await call('state')).downloads.length,1,'Unmounted actor exported stale report');
 await call('mode','normal');await mount('foreign');assert.equal(await count(label),0);
 assert.ok(!await has('SYN-DEBIT'),'Foreign actor saw previous report');
 await mount('viewer');await openPeriod();assert.equal(await count('Post synthetic draft'),0);
 await call('mount','viewer','th');await seen('ผังบัญชี');await select('รอบบัญชี','2026-11-01 – 2026-11-30 / เปิด');await seen('งบทดลองของรอบบัญชี (เฉพาะรายการที่ลงบัญชีแล้ว) — THB');
 await call('mount','viewer','zh-TW');await seen('會計科目表');await select('會計期間','2026-11-01 – 2026-11-30 / 開放');await seen('期間試算表（僅已過帳分錄）— THB');
 facts=await call('state');assert.equal(facts.transportError,'');assert.equal(facts.writes,0);assert.equal(facts.downloads.length,1);assert.deepEqual(dialogs,[]);
 // Exercise nonzero P&L after legacy movement assertions so those counts stay exact.
 await call('profitLossFixture',true);await mount('viewer');await openPeriod();
 await button('Load reconciled profit and loss');await seen('Net income movement: THB 59.03');await idle();
 await seen('Same-snapshot source reconciliation');
 const pnlLabel='Export reconciled profit and loss CSV';
 await button(pnlLabel);await until(async()=>(await call('state')).downloads.length===2,'P&L fresh export missing');
 facts=await call('state');assert.ok(facts.pnlReads>=2);assert.equal(facts.downloads[1].filename,'synthetic-profit-loss-movements-2026-11-01-2026-11-30.csv');
 assert.ok(facts.downloads[1].csv.includes('"NET_INCOME",,,,,,59.03'));
 await seen('Revenue movement: THB 90.05');await seen('Expense movement: THB 31.02');
 assert.ok(facts.downloads[1].csv.includes('"ACCOUNT","SYN-REVENUE","Synthetic revenue","REVENUE",0.00,90.05,90.05'));
 assert.ok(facts.downloads[1].csv.includes('"ACCOUNT","SYN-EXPENSE","Synthetic expense","EXPENSE",31.02,0.00,31.02'));
 await call('pnlMode','malformed');await button('Load reconciled profit and loss');await seen('Profit and loss reconciliation unavailable.');await idle();
 assert.equal(await count(pnlLabel),0);
 await button('Load reconciled profit and loss');await seen('Net income movement: THB 59.03');await idle();
 await call('pnlMode','hold');await button(pnlLabel);await until(async()=>(await call('state')).pending,'P&L download did not enter race');
 await mount('none');await call('release');await sleep(150);
 assert.equal((await call('state')).downloads.length,2,'Unmounted actor exported stale P&L');
 await mount('foreign');assert.equal(await count(pnlLabel),0);
 await call('mount','viewer','th');await seen('ผังบัญชี');await select('รอบบัญชี','2026-11-01 – 2026-11-30 / เปิด');
 await button('เรียกดูการกระทบยอดกำไรขาดทุน');await seen('ความเคลื่อนไหวกำไรสุทธิ: THB 59.03');await idle();
 await call('mount','viewer','zh-TW');await seen('會計科目表');await select('會計期間','2026-11-01 – 2026-11-30 / 開放');
 await button('載入已調節的損益');await seen('淨利異動: THB 59.03');await idle();
 assert.equal((await call('state')).writes,0);assert.equal((await call('state')).transportError,'');
 console.log('ACC08_MOVEMENT_BROWSER_PASS: native Chromium, actual React/MUI, fresh export, exact CSV, denied/malformed/stale scope, locale and read-only synthetic transport; no DB or operational posting');
}catch(e){console.error('ACC08_MOVEMENT_BROWSER_FAIL',String(e),stderr);throw e;}
finally{
 if(ws)ws.close();
 if(child&&child.exitCode===null){child.kill('SIGTERM');for(let i=0;i<30&&child.exitCode===null;i++)await sleep(100);if(child.exitCode===null)child.kill('SIGKILL');}
 await vite.close();await rm(temporary,{recursive:true,force:true});
}
