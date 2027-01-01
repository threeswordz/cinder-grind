// Actual Chromium with trusted CDP pointer input; synthetic transport, no database or credentials.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=fileURLToPath(new URL('../../apps/web/',import.meta.url)),repository=fileURLToPath(new URL('../../',import.meta.url));
const require=createRequire(path.join(root,'package.json'));
const {createServer,transformWithOxc}=await import(pathToFileURL(require.resolve('vite')).href);
const chrome=['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','google-chrome','chromium','chromium-browser'].find(bin=>spawnSync(bin,['--version'],{stdio:'ignore'}).status===0);
assert.ok(chrome,'Actual Chromium required');
const tmp=await mkdtemp(path.join(os.tmpdir(),'erp-hr03-leave-'));
const harness=(await readFile(new URL('./hr03-leave-year-browser-fixture.tsx',import.meta.url),'utf8'))
 .replace('/@fs__REVIEW__','/@fs'+path.join(repository,'apps/api/src/hr/requests/leave-entitlement.ts'));
const vite=await createServer({root,configFile:false,cacheDir:path.join(tmp,'vite'),
 // Prebundle up front: a late dependency discovery reloads the page mid-journey.
 optimizeDeps:{include:['react','react-dom','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','@mui/material','@emotion/react','@emotion/styled','@tanstack/react-query','zod']},
 server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[repository]}},plugins:[{name:'hr03-leave-fixture',
  configureServer(server){server.middlewares.use((req,res,next)=>{if(req.url!=='/__leave')return next();res.setHeader('Content-Type','text/html');
   res.end('<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"></head><body><div id="root"></div><script type="module" src="/__leave.tsx"></script></body></html>');});},
  resolveId(id){if(id==='/__leave.tsx')return '\0leave.tsx';},
  async load(id){if(id==='\0leave.tsx')return transformWithOxc(harness,path.join(root,'__leave.tsx'),{lang:'tsx',jsx:{runtime:'automatic'}});}}]});
let child,ws,seq=0,stage='startup';const pending=new Map(),errors=[],sleep=ms=>new Promise(r=>setTimeout(r,ms)),q=JSON.stringify;
async function wait(fn,label,ms=12000){const until=Date.now()+ms;let last;while(Date.now()<until){try{last=await fn();if(last)return last;}catch(e){last=String(e);}await sleep(60);}throw Error('Timed out: '+label+'; last='+q(last));}
const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},12000);
 pending.set(id,m=>{clearTimeout(timer);m.error?reject(Error(q(m.error))):resolve(m.result);});ws.send(q({id,method,params}));});
async function evaluate(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value;}
const box='[data-testid="hr03-leave-year"]',panel='[data-testid="hr03-request-panel"]';
const exists=s=>evaluate('!!document.querySelector('+q(s)+')'),text=s=>evaluate('document.querySelector('+q(s)+')?.textContent??""');
const balance=kind=>text(box+' [data-kind="'+kind+'"]'),state=()=>evaluate('window.leaveFixture.state()');
async function click(scope,label){
 const p=await wait(()=>evaluate('(()=>{const e=[...document.querySelectorAll('+q(scope+' button')+')].find(b=>b.textContent.trim()==='+q(label)+'&&!b.disabled);if(!e)return null;e.scrollIntoView({block:"center"});const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return e.contains(document.elementFromPoint(x,y))?{x,y}:null})()'),'button '+label);
 for(const type of ['mouseMoved','mousePressed','mouseReleased'])await send('Input.dispatchMouseEvent',{type,...p,...(type==='mouseMoved'?{}:{button:'left',clickCount:1})});
}
const mode=async m=>{await evaluate('window.leaveFixture.mode('+q(m)+')');await click(box,'Refresh balance');};
try{
 await vite.listen();const url='http://127.0.0.1:'+vite.httpServer.address().port+'/__leave';
 child=spawn(chrome,['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--no-proxy-server','--no-first-run','--window-size=1280,1000','--remote-debugging-port=0','--user-data-dir='+path.join(tmp,'chrome'),url],{stdio:'ignore'});
 const port=await wait(async()=>(await readFile(path.join(tmp,'chrome','DevToolsActivePort'),'utf8')).split('\n')[0],'Chrome port',30000);
 const target=await wait(async()=>(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page'&&x.url===url),'Chrome page');
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
 ws.addEventListener('message',event=>{const m=JSON.parse(event.data);if(pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}else if(m.method==='Runtime.exceptionThrown')errors.push(q(m.params));});
 await send('Runtime.enable');await wait(()=>exists(box),'leave panel',45000);
 // The default year follows the clock, so move to the fixture year explicitly.
 stage='year';for(let year=Number(await evaluate('document.querySelector('+q(box)+').dataset.year'));year!==2026;year+=year<2026?1:-1){await click(box,year<2026?'Next year':'Previous year');}
 await wait(async()=>(await balance('PERSONAL')).includes('Remaining: 2.5 days'),'2026 personal balance');
 assert.match(await balance('ANNUAL'),/Entitled: 3 days · Used: 0 days · Remaining: 3 daysEligible from: 2026-07-01/);
 assert.match(await text(box),/not deducted: 1/);
 await click(box,'Previous year');await wait(async()=>(await balance('PERSONAL')).includes('Entitled: 1.5 days'),'2025 proportional personal leave');
 assert.match(await balance('ANNUAL'),/Entitled: 0 days/);assert.equal((await state()).reads.at(-1).year,2025);
 await click(box,'Next year');await wait(async()=>(await balance('ANNUAL')).includes('Entitled: 3 days'),'back to 2026');
 stage='excess';await mode('excess');await wait(async()=>/Remaining: 0 days.*separate unpaid leave request: 1.5 days/.test(await balance('PERSONAL')),'excess warning');
 stage='held';await mode('held');await wait(()=>exists('[data-testid="hr03-leave-year-held"]'),'held reasons');
 assert.match(await text(box),/unrecognized leave type/);assert.equal(await exists('[data-testid="hr03-leave-balance"]'),false);
 for(const [language,expected] of [['th','ไม่รู้จักประเภทการลา'],['zh-TW','無法辨識的假別'],['en','unrecognized leave type']]){await evaluate('window.leaveFixture.language('+q(language)+')');await wait(async()=>(await text(box)).includes(expected),language+' held reason');}
 for(const [name,m] of [['wrong employee','wrong'],['withdrawn access','revoked']]){
  stage=name;await mode('normal');await wait(()=>exists('[data-testid="hr03-leave-balance"]'),name+' starts with a balance');
  await mode(m);await wait(()=>exists('[data-testid="hr03-leave-year-unavailable"]'),name+' warning');assert.equal(await exists('[data-testid="hr03-leave-balance"]'),false,name+' must clear figures');
 }
 stage='approval';await mode('normal');await wait(async()=>(await balance('PERSONAL')).includes('Used: 0.5 days'),'before approval');
 await click(panel,'Approval history / Approve');await click('[data-testid="hr03-review-form"]','Approve');
 await wait(async()=>(await balance('PERSONAL')).includes('Used: 1.5 days'),'balance follows approval without a manual refresh',8000);
 assert.equal(await exists('[data-testid="hr03-leave-pending"]'),false);assert.deepEqual((await state()).decisions.map(d=>d.action),['APPROVE']);
 stage='phone';await send('Emulation.setDeviceMetricsOverride',{width:360,height:740,deviceScaleFactor:1,mobile:true});await sleep(200);
 assert.ok(await evaluate('(()=>{const r=document.querySelector('+q(box)+').getBoundingClientRect();return r.left>=0&&r.right<=360&&document.documentElement.scrollWidth<=360})()'),'No sideways scrolling at phone width');
 stage='denied roles';for(const actor of ['foreman','store','overtime']){
  const before=(await state()).reads.length;await evaluate('window.leaveFixture.actor('+q(actor)+')');
  await wait(async()=>await exists(panel)&&!await exists(box),actor+' has no balance');await sleep(300);assert.equal((await state()).reads.length,before,actor+' must not request a balance');
 }
 assert.deepEqual(errors,[]);
 console.log('HR03_LEAVE_YEAR_BROWSER_PASS: year change, proportional and excess leave, holds in three languages, wrong receipt and withdrawn access clear figures, approval refresh, phone width, role visibility; synthetic transport only');
}catch(error){console.error('HR03_LEAVE_YEAR_BROWSER_FAIL stage='+stage,error,errors);process.exitCode=1;
}finally{ws?.close();if(child){child.kill('SIGTERM');await Promise.race([new Promise(r=>child.once('close',r)),sleep(2000)]);if(child.exitCode===null)child.kill('SIGKILL');}await vite.close();await rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
