// Actual Chromium, wall-clock CDP input, synthetic transport only; no DB or credentials.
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
assert.ok(chrome,'Actual Chromium required');
const tmp=await mkdtemp(path.join(os.tmpdir(),'erp-hr03-browser-'));
const harness=await readFile(new URL('./hr03-request-browser-fixture.tsx',import.meta.url),'utf8');
const vite=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'hr03-browser-fixture',configureServer(server){server.middlewares.use((req,res,next)=>{
 if(req.url!=='/__hr03')return next();res.setHeader('Content-Type','text/html');
 res.end('<!doctype html><html lang="en-US"><body><div id="root"></div><script type="module" src="/__hr03.tsx"></script></body></html>');});},
 resolveId(id){if(id==='/__hr03.tsx')return '\0hr03.tsx';},
 async load(id){if(id==='\0hr03.tsx')return transformWithOxc(harness,path.join(root,'__hr03.tsx'),{lang:'tsx',jsx:{runtime:'automatic'}});}
}]});
let child,ws,stage='startup',seq=0;
const pending=new Map(),errors=[];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(fn,label,ms=12000){const until=Date.now()+ms;let last;while(Date.now()<until){try{last=await fn();if(last)return last;}catch(e){last=String(e);}await sleep(80);}throw Error('Timed out '+label+'; last='+JSON.stringify(last));}
function send(method,params={}){return new Promise((resolve,reject)=>{const id=++seq;const timeout=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},12000);
 pending.set(id,{resolve:v=>{clearTimeout(timeout);resolve(v);},reject:e=>{clearTimeout(timeout);reject(e);}});ws.send(JSON.stringify({id,method,params}));});}
async function evaluate(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value;}
const q=s=>JSON.stringify(s);
const panel='[data-testid="hr03-request-panel"]',maker='[data-testid="hr03-maker-form"]',review='[data-testid="hr03-review-form"]',controls='[data-testid="fixture-controls"]';
const card=id=>'[data-testid="hr03-request-revision"][data-revision-id="'+id+'"]';
const snap=()=>evaluate('window.hr03Fixture?.snapshot()');
const buttonExpr=(scope,label)=>'Array.from(document.querySelectorAll('+q(scope+' button')+')).find(e=>e.textContent.trim()==='+q(label)+'&&!e.disabled)';
const fieldExpr=(scope,selector,index=0)=>'document.querySelectorAll('+q(scope+' '+selector)+')['+index+']';
const has=(scope,text)=>evaluate('document.querySelector('+q(scope)+')?.textContent.includes('+q(text)+')===true');
async function point(expr,left=false){return wait(()=>evaluate('(()=>{const e='+expr+';if(!e||e.disabled||e.getAttribute("aria-disabled")==="true")return null;e.scrollIntoView({block:"center",inline:"nearest"});const r=e.getBoundingClientRect();return r.width&&r.height?{x:'+(left?'r.left+12':'r.left+r.width/2')+',y:r.top+r.height/2}:null;})()'),'visible enabled control '+expr);}
async function mouse({x,y}){await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});await send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});}
async function click(scope,label){await mouse(await point(buttonExpr(scope,label)));}
async function key(k,code,vk,modifiers=0,text){const params={key:k,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk,modifiers,...(text?{text,unmodifiedText:text}:{})};await send('Input.dispatchKeyEvent',{type:'keyDown',...params});await send('Input.dispatchKeyEvent',{type:'keyUp',key:k,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk,modifiers});}
// MUI multiline TextField uses an editable textarea and a hidden autosize mirror.
 // Resolve the actual label-linked control, not an arbitrary textarea or its mirror.
const reasonExpr=scope=>'(()=>{const form=document.querySelector('+q(scope)+');if(!form)return null;const controls=[...form.querySelectorAll("label")].filter(l=>l.textContent.trim()==="Reason").map(l=>l.control).filter(e=>e instanceof HTMLTextAreaElement&&form.contains(e)&&e.isConnected&&!e.disabled&&!e.readOnly&&e.tabIndex>=0&&!e.closest("[aria-hidden=true],[inert]")&&getComputedStyle(e).visibility==="visible"&&getComputedStyle(e).display!=="none");return controls.length===1?controls[0]:null})()';
async function reasonInput(scope,value){
 const expr=reasonExpr(scope);
 // Capture only synthetic form diagnostics, with bounded chronological events.
 await evaluate('(()=>{window.__hr03ReasonTrace=[];window.__hr03ReasonAbort?.abort();const ac=new AbortController();window.__hr03ReasonAbort=ac;const form=document.querySelector('+q(scope)+');if(!form)throw Error("Reason form missing");for(const type of ["pointerdown","mousedown","focusin","focusout","mouseup","click","keydown","beforeinput","input","change"])document.addEventListener(type,e=>{const t=e.target;if(!(t instanceof Element))return;const hit=form.contains(t);window.__hr03ReasonTrace.push({type,ms:Math.round(performance.now()),inForm:hit,tag:t.tagName,id:t.id,hidden:t.getAttribute("aria-hidden"),trusted:e.isTrusted,value:t instanceof HTMLTextAreaElement?t.value:undefined,active:document.activeElement?.id||document.activeElement?.tagName});if(window.__hr03ReasonTrace.length>48)window.__hr03ReasonTrace.shift()},{capture:true,signal:ac.signal});})()');
 try{
  const p=await wait(()=>evaluate('(()=>{const e='+expr+';if(!e)return null;e.scrollIntoView({block:"center",inline:"nearest"});const r=e.getBoundingClientRect();if(!r.width||!r.height)return null;const x=r.left+r.width/2,y=r.top+r.height/2;return document.elementFromPoint(x,y)===e?{x,y,id:e.id}:null})()'),'visible label-linked Reason hit target');
  await mouse(p);
  await wait(()=>evaluate('(()=>{const e='+expr+';return !!e&&e.id==='+q(p.id)+'&&document.activeElement===e})()'),'Reason editable textarea focus');
  await key('a','KeyA',65,2);
  assert.ok(await evaluate('document.activeElement===('+expr+')'),'Reason focus retained after selection');
  await send('Input.insertText',{text:value});
  await wait(()=>evaluate('(()=>{const e='+expr+';return !!e&&e.value==='+q(value)+'&&document.activeElement===e})()'),'Reason exact editable value');
  assert.ok(await evaluate('window.__hr03ReasonTrace.some(e=>e.type==="input"&&e.id==='+q(p.id)+'&&e.inForm&&e.trusted&&e.value==='+q(value)+')'),'Reason trusted input event and value');
 }catch(error){
  const diagnostic=await evaluate('(()=>{const e='+expr+';const form=document.querySelector('+q(scope)+');return {active:document.activeElement?.outerHTML.slice(0,300),resolved:e?.id??null,textareas:[...form?.querySelectorAll("textarea")??[]].map(t=>{const r=t.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,h=document.elementFromPoint(x,y),c=getComputedStyle(t);return {id:t.id,labels:[...t.labels??[]].map(l=>l.textContent),hidden:t.getAttribute("aria-hidden"),readOnly:t.readOnly,disabled:t.disabled,tabIndex:t.tabIndex,visibility:c.visibility,pointerEvents:c.pointerEvents,rect:{x,y,width:r.width,height:r.height},hit:h?.tagName,hitId:h?.id,value:t.value}}),events:window.__hr03ReasonTrace}})()');
  console.error('HR03_REASON_INTERACTION_FAILURE',scope,JSON.stringify(diagnostic));throw error;
 }finally{await evaluate('window.__hr03ReasonAbort?.abort()');}
}
async function input(scope,selector,value,index=0){if(selector==='textarea')return reasonInput(scope,value);await mouse(await point(fieldExpr(scope,selector,index)));await key('a','KeyA',65,2);await send('Input.insertText',{text:value});await wait(()=>evaluate(fieldExpr(scope,selector,index)+'?.value==='+q(value)),'input '+selector);}
async function date(value,index=0){const expr=fieldExpr(maker,'input[type=date]',index);await mouse(await point(expr,true));
 const [y,m,d]=value.split('-');for(const digit of m+d+y)await key(digit,'Digit'+digit,48+Number(digit),0,digit);
 await key('Tab','Tab',9);await wait(()=>evaluate(expr+'?.value==='+q(value)),'actual date input '+value);}
async function select(index,label){const expr=fieldExpr(maker,'[role=combobox]',index);await mouse(await point(expr));
 const owner=await wait(()=>evaluate('(()=>{const e='+expr+';return e?.getAttribute("aria-expanded")==="true"&&e.getAttribute("aria-controls")})()'),'MUI owned listbox open');
 const option='Array.from(document.getElementById('+q(owner)+')?.querySelectorAll("[role=option]")??[]).find(e=>e.textContent.trim()==='+q(label)+'&&e.getAttribute("aria-disabled")!=="true")';
 await mouse(await point(option));await wait(()=>evaluate('(()=>{const e='+expr+';return e?.getAttribute("aria-expanded")==="false"&&e.textContent.trim()==='+q(label)+'})()'),'MUI selected '+label);}
async function switchActor(a){await click(controls,a);await wait(async()=>{const s=await snap();return s?.actor===a&&(a==='outsider'?!(await evaluate('!!document.querySelector('+q(panel)+')')):await evaluate('!!document.querySelector('+q(panel)+')'));},'actor '+a);}
async function seen(id,state){await wait(()=>has(card(id),state),'revision '+id+' '+state);}
async function lastCommand(count){return wait(async()=>{const s=await snap();assert.equal(s.transportError,'');return s.commands.length>=count?s.commands.at(-1):null;},'command '+count);}
async function mutate(scope,label){const n=(await snap()).commands.length;await click(scope,label);const c=await lastCommand(n+1);await wait(()=>evaluate('!!document.querySelector("[data-testid=hr03-command-recorded]")'),'command receipt');return c;}
async function decide(id,actor,action,reason=''){await switchActor(actor);await seen(id,'SUBMITTED');await click(card(id),'Approval history / Approve');if(reason)await input(review,'textarea',reason);return mutate(review,action);}
async function checkRead(expect){await wait(async()=>{const s=await snap();return JSON.stringify(s.reads.at(-1)?.query)===JSON.stringify(expect);},'query '+JSON.stringify(expect));}
try{
 await vite.listen();const url='http://127.0.0.1:'+vite.httpServer.address().port+'/__hr03';
 child=spawn(chrome,['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--no-proxy-server','--lang=en-US','--window-size=1400,1000','--remote-debugging-port=0','--user-data-dir='+tmp,url],{stdio:['ignore','ignore','pipe']});
 child.stderr.on('data',c=>{errors.push(String(c));if(errors.length>30)errors.shift();});
 const port=await wait(async()=>{try{return (await readFile(path.join(tmp,'DevToolsActivePort'),'utf8')).split('\n')[0];}catch{return null;}},'Chrome CDP port');
 const target=await wait(async()=>{const list=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();return list.find(x=>x.type==='page'&&x.url.includes('/__hr03'));},'Chrome target');
 ws=new WebSocket(target.webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
 ws.addEventListener('message',event=>{const m=JSON.parse(event.data);const p=pending.get(m.id);if(p){pending.delete(m.id);if(m.error)p.reject(Error(JSON.stringify(m.error)));else p.resolve(m.result);}else if(m.method==='Runtime.exceptionThrown')errors.push(JSON.stringify(m.params.exceptionDetails));});
 await send('Runtime.enable');await wait(()=>evaluate('!!document.querySelector('+q(panel)+')&&!!window.hr03Fixture'),'panel ready',30000);
 stage='pagination';await checkRead({});let s=await snap();const seed=s.seed;const seedRow=s.rows.find(r=>r.requestId===seed&&r.version===3);
 await click(panel,'Next page');await checkRead({after:s.rows.find(r=>r.requestId===seed&&r.version===2).revisionId});
 await click(panel,'First page');await checkRead({});await seen(seedRow.revisionId,'APPROVED');
 await click(card(seedRow.revisionId),'Request history');await checkRead({requestId:seed});
 await click(panel,'Next page');await checkRead({requestId:seed,beforeVersion:'2'});await click(panel,'All requests');await checkRead({});
 stage='multi-day maker submit';await click(panel,'New request');await input(maker,'input[type=text]','SYNTHETIC');
 await date('2026-11-20');await click(maker,'Add day');await date('2026-11-21',1);await select(1,'Morning half');
 assert.equal(await evaluate('!!('+buttonExpr(maker,'Submit')+')'),false,'reason required');
 await input(maker,'textarea','Synthetic multi-day');const sent=await mutate(maker,'Submit');
 assert.deepEqual(sent.body.days,[{workDate:'2026-11-20',leavePortion:'FULL_DAY'},{workDate:'2026-11-21',leavePortion:'HALF_AM'}]);
 const requestId=sent.body.requestId,v1=sent.body.revisionId;await seen(v1,'SUBMITTED');
 stage='return/resubmit and ordered approval';await switchActor('second');
 assert.equal(await evaluate('!!('+buttonExpr(card(v1),'Approval history / Approve')+')'),false,'later checker cannot act');
 await decide(v1,'first','Return','Correct dates');await switchActor('maker');await seen(v1,'RETURNED');
 await click(card(v1),'Resubmit');await input(maker,'textarea','Resubmitted reason');const again=await mutate(maker,'Submit');
 assert.equal(again.body.operation,'RESUBMISSION');assert.equal(again.body.expectedVersion,1);assert.equal(again.body.requestId,requestId);assert.notEqual(again.body.revisionId,v1);
 const v2=again.body.revisionId;await decide(v2,'first','Approve');await decide(v2,'second','Approve');await switchActor('maker');await seen(v2,'APPROVED');
 stage='rejected correction and effective cancellation';await click(card(v2),'Correct');await select(0,'Afternoon half');await input(maker,'textarea','Change first day');const correction=await mutate(maker,'Submit');const v3=correction.body.revisionId;
 await decide(v3,'first','Reject','Keep approved facts');await switchActor('maker');await seen(v3,'REJECTED');assert.ok(await has(card(v3),'Effective approved version: v2'));
 await click(card(v3),'Request cancellation');assert.ok(await evaluate(fieldExpr(maker,'input[type=date]',0)+'.disabled'));await input(maker,'textarea','Cancel approved request');const cancel=await mutate(maker,'Submit');
 assert.equal(cancel.body.expectedVersion,3);assert.deepEqual(cancel.body.days,sent.body.days);const v4=cancel.body.revisionId;
 await decide(v4,'first','Approve');await decide(v4,'second','Approve');await switchActor('maker');await seen(v4,'APPROVED');assert.equal(await evaluate('!!('+buttonExpr(card(v4),'Correct')+')'),false);
 await click(card(v4),'Request history');await checkRead({requestId});await seen(v3,'REJECTED');await click(panel,'Next page');await checkRead({requestId,beforeVersion:'3'});await seen(v1,'RETURNED');await click(panel,'All requests');
 stage='OT and lost receipt';await click(controls,'OT scope');await wait(()=>has(panel,'OT-SYN'),'OT scope');await click(panel,'New request');await date('2026-11-22');await input(maker,'input[type=number]','90');await input(maker,'textarea','Synthetic OT');
 await click(controls,'Lose next receipt');const n=(await snap()).commands.length;await click(maker,'Submit');const lost=await lastCommand(n+1);
 await wait(()=>evaluate('!!document.querySelector("[data-testid=hr03-command-failed]")'),'lost receipt');await click(panel,'Retry same command');const retry=await lastCommand(n+2);
 assert.deepEqual(retry.body,lost.body);await wait(()=>evaluate('!!document.querySelector("[data-testid=hr03-command-recorded]")'),'retry receipt');
 s=await snap();assert.equal(s.rows.filter(r=>r.revisionId===lost.body.revisionId).length,1);assert.equal(lost.body.days[0].requestedOvertimeMinutes,90);
 await seen(lost.body.revisionId,'SUBMITTED');assert.ok(await has(card(lost.body.revisionId),'Actual overtime: not linked'));assert.equal(s.rows.find(r=>r.revisionId===lost.body.revisionId).days[0].actualOvertimeMinutes,null);
 stage='scope switch and revocation';await click(panel,'New request');await click(controls,'Leave scope');await wait(()=>has(panel,'LEAVE-SYN'),'leave scope');
 assert.equal(await evaluate('!!document.querySelector('+q(maker)+')'),false);assert.equal(await has(panel,'OT-SYN'),false);
 await click(controls,'Revoke fixture access');await click(panel,'Refresh');await wait(()=>evaluate('!!document.querySelector("[data-testid=hr03-unavailable]")&&!document.querySelector('+q(panel)+')'),'revoked unavailable');
 await switchActor('outsider');assert.equal(await evaluate('!!document.querySelector('+q(panel)+')'),false);
 s=await snap();assert.equal(s.transportError,'');assert.equal(await evaluate('document.body.textContent.includes("PRIVATE_SENTINEL_NOT_VISIBLE")'),false);
 console.log('HR03_REQUEST_BROWSER_PASS: real Chromium CDP input; synthetic transport only; pagination, multi-day, return/resubmit, ordered approval, rejection/cancellation, OT null, retry, scope and revocation');
}catch(e){let diag={};try{diag=await evaluate('({actor:window.hr03Fixture?.snapshot().actor,scope:window.hr03Fixture?.snapshot().scope,transportError:window.hr03Fixture?.snapshot().transportError,active:document.activeElement?.outerHTML.slice(0,500),combos:[...document.querySelectorAll("[role=combobox]")].map(e=>({expanded:e.getAttribute("aria-expanded"),controls:e.getAttribute("aria-controls"),text:e.textContent})),options:[...document.querySelectorAll("[role=option]")].map(e=>e.textContent),body:document.body?.innerText.slice(-4000)})');}catch{}console.error('HR03_BROWSER_FAILURE',stage,JSON.stringify(diag),errors.slice(-4));throw e;
}finally{ws?.close();if(child){child.kill('SIGTERM');await Promise.race([new Promise(r=>child.once('close',r)),sleep(1500)]);if(child.exitCode===null)child.kill('SIGKILL');}await vite.close();await rm(tmp,{recursive:true,force:true});}
