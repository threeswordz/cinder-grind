// Invoked by the isolated PostgreSQL/HTTP fixture while its synthetic app is live.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';

const [chrome]=process.argv.slice(2);
let input='';
for await(const chunk of process.stdin)input+=chunk;
const {api,actor,sessionToken,projectCode,journey='allocation',orderId,eventId,pdfName,expectedEvidence,expectedStatus,action,csrfToken}=JSON.parse(input);
assert.ok(['allocation','pdf','evidence','cancellation'].includes(journey));
const target=new URL(api);
assert.equal(target.hostname,'127.0.0.1');
assert.equal(target.protocol,'http:');
assert.equal(target.pathname,'/api/v1');
assert.ok(target.port);
const root=fileURLToPath(new URL('../../apps/web/',import.meta.url));
const resolve=createRequire(join(root,'package.json')).resolve;
const {createServer,transformWithOxc}=await import(pathToFileURL(resolve('vite')).href);
const profile=await mkdtemp(join(tmpdir(),'erp-xp-browser-'));
const downloads=join(profile,'downloads');await mkdir(downloads);
const pageScript='/__xp-disposable.tsx';
const vite=await createServer({
 root,configFile:false,define:{'import.meta.env.VITE_API_BASE_URL':JSON.stringify('/api/v1')},
 server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api/v1':{target:target.origin}}},
 plugins:[{
  name:'xp-disposable-fixture',
  configureServer(server){server.middlewares.use((req,res,next)=>{
   if(req.url!=='/__xp-disposable')return next();
   res.setHeader('Content-Type','text/html');
   res.end('<!doctype html><div id="root"></div><script type="module" src="'+pageScript+'"></script>');
  });},
  resolveId(id){if(id===pageScript)return join(root,pageScript);},
  load(id){if(id!==join(root,pageScript))return;
   return transformWithOxc(`
     import React from 'react';
     import {createRoot} from 'react-dom/client';
     import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
     import {XpPurchaseOrdersPanel} from './src/xp/XpPurchaseOrdersPanel';
     import {setCsrfToken} from './src/api/client';
     setCsrfToken(${JSON.stringify(csrfToken??null)});
     createRoot(document.getElementById('root')).render(
      <QueryClientProvider client={new QueryClient()}><XpPurchaseOrdersPanel actor={${JSON.stringify(actor)}}/></QueryClientProvider>);
   `,id,{lang:'tsx',jsx:{runtime:'automatic'}});
  },
 }],
});

let child,ws,stderr='',sequence=0;
const pending=new Map();
// Only synthetic endpoint statuses and suggested filenames, never cookies or response bodies.
const downloadRequests=new Map(),downloadResponses=[],downloadEvents=[];
function send(method,params={},timeoutMs=8000){
 return new Promise((resolve,reject)=>{
  const id=++sequence;
  const timer=setTimeout(()=>{pending.delete(id);reject(Error('Chromium timed out: '+method+' (socket='+ws.readyState+', exit='+child.exitCode+', signal='+child.signalCode+')'));},timeoutMs);
  pending.set(id,{resolve,reject,timer});
  ws.send(JSON.stringify({id,method,params}));
 });
}
async function evaluate(expression){
 const value=await send('Runtime.evaluate',{expression,returnByValue:true});
 if(value.exceptionDetails)throw Error(value.exceptionDetails.text);
 return value.result.value;
}
async function until(check,label){
 for(let pass=0;pass<150;pass++){
  if(child?.exitCode!==null)throw Error('Chromium exited: '+stderr);
  const result=await check();
  if(result)return result;
  await sleep(100);
 }
 throw Error(label);
}
async function click(expression,label){
 const point=await until(()=>evaluate(`(() => {
  const element=${expression};
  if(!element||element.disabled)return null;
  element.scrollIntoView({block:'center'});
  const rect=element.getBoundingClientRect();
  const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
  const hit=document.elementFromPoint(x,y);
  return rect.width&&rect.height&&hit&&(hit===element||element.contains(hit))?{x,y}:null;
 })()`),label);
 await send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',buttons:1,clickCount:1});
 await send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
}

try{
 await vite.listen();
 const address=vite.httpServer.address();
 assert.ok(address&&typeof address==='object');
 const origin='http://127.0.0.1:'+address.port;
 // Disposable synthetic cookies must not depend on a real OS keychain or
 // interactive credential-store prompts (notably on repeated macOS launches).
 const credentialStore=process.platform==='darwin'?['--use-mock-keychain']:process.platform==='linux'?['--password-store=basic']:[];
 child=spawn(chrome,['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--no-proxy-server',...credentialStore,
  '--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'--window-size=1280,1000','about:blank'],
  {stdio:['ignore','ignore','pipe'],env:{PATH:process.env.PATH,HOME:profile}});
 child.stderr.on('data',data=>{stderr=(stderr+data).slice(-3000);});
 let startupError;
 child.on('error',error=>{startupError=error;});
 const debuggerPort=await until(async()=>{
  if(startupError)throw startupError;
  try{return Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{return 0;}
 },'Chromium debugger did not start. '+stderr);
 const tabs=await (await fetch('http://127.0.0.1:'+debuggerPort+'/json/list')).json();
 const tab=tabs.find(entry=>entry.type==='page');
 assert.ok(tab?.webSocketDebuggerUrl);
 ws=new WebSocket(tab.webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{
  ws.addEventListener('open',resolve,{once:true});
  ws.addEventListener('error',reject,{once:true});
 });
 ws.addEventListener('message',event=>{
  const message=JSON.parse(event.data);
  if(message.method==='Network.requestWillBeSent'){
   const {requestId,request}=message.params;
   const url=new URL(request.url);
   if(url.pathname.endsWith('/pdf')||url.pathname.endsWith('/evidence'))downloadRequests.set(requestId,url.pathname.endsWith('/pdf')?'pdf':'evidence');
  }
  if(message.method==='Network.responseReceived'&&downloadRequests.has(message.params.requestId)){
   const {requestId,response}=message.params;
   downloadResponses.push({kind:downloadRequests.get(requestId),status:response.status});
  }
  if(message.method==='Page.downloadWillBegin')downloadEvents.push({filename:message.params.suggestedFilename});
  if(message.method==='Page.downloadProgress')downloadEvents.push({state:message.params.state});
  const request=pending.get(message.id);
  if(!request)return;
  clearTimeout(request.timer);
  pending.delete(message.id);
  if(message.error)request.reject(Error(message.error.message));
  else request.resolve(message.result);
 });
 ws.addEventListener('close',()=>{
  for(const [id,request] of pending){clearTimeout(request.timer);pending.delete(id);request.reject(Error('Chromium debugger socket closed'));}
 });
 await send('Network.enable');
 const cookie=await send('Network.setCookie',{name:'erp_session',value:sessionToken,url:origin,httpOnly:true},15000);
 assert.equal(cookie.success,true);
 await send('Page.enable');
 await send('Page.navigate',{url:origin+'/__xp-disposable'});
 await until(()=>evaluate("document.body?.textContent.includes('Project purchase allocations')"),'XP allocation workspace did not render');
 if(journey==='allocation'){
 await click("document.querySelector('[role=combobox]')",'Project selector missing');
 await click(`[...document.querySelectorAll('[role=option]')].find(el=>el.textContent.startsWith(${JSON.stringify(projectCode)}))`,'Synthetic Project option missing');
 await until(()=>evaluate("document.body.textContent.includes('Net received across approved revisions: 10.0000') && document.body.textContent.includes('Remaining to receive: 8.0000')"),'Current Project allocation did not show 10 received and 8 remaining');
 console.log('XP_DISPOSABLE_BROWSER_ALLOCATION_PASS');

 }else{
  assert.match(orderId,/^[0-9a-f-]{36}$/);
  const selector=id=>'document.querySelector('+JSON.stringify('[data-testid="'+id+'"]')+')';
  await click(selector('xp-order-'+orderId),'Synthetic PO not found');
  if(journey==='pdf'||journey==='evidence'){
   // A fresh profile for each protected download avoids conflating the
   // application's behavior with Chromium's multiple-download restrictions.
   // Both journeys still require actual authenticated HTTP and exact files.
   const name=journey==='pdf'?pdfName:'sent-proof.pdf';
   assert.equal(basename(name),name);assert.match(name,/\.pdf$/i);
   await send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:downloads});
   await click(selector(journey==='pdf'?'xp-approved-pdf':'xp-dispatch-evidence-'+eventId),'Download action missing');
   let bytes;
   try{
    bytes=await until(async()=>{try{const b=await readFile(join(downloads,name));return b.length>5?b:null;}catch{return null;}},journey+' not downloaded');
   }catch(error){
    throw Error(JSON.stringify({journey,downloadResponses,downloadEvents,files:await readdir(downloads)}),{cause:error});
   }
   assert.deepEqual(downloadResponses.filter(r=>r.kind===journey).map(r=>r.status),[200]);
   if(journey==='pdf')assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
   else assert.equal(bytes.toString('utf8'),expectedEvidence);
   console.log('XP_DISPOSABLE_BROWSER_'+journey.toUpperCase()+'_PASS');
  }else{
   const panel=selector('xp-cancellation-case');
   if(action){
    assert.ok(['PM_RETURN','BEN_REJECT'].includes(action));
    const control=selector('xp-cancel-'+action);
    await until(()=>evaluate('Boolean('+control+')'),'Authorized cancellation decision missing');
    const input=panel+'.querySelector("input")';
    await click(input,'Cancellation reason field missing');
    await send('Input.insertText',{text:'Synthetic browser review'});
    await click(control,'Cancellation decision not enabled');
   }
   await until(()=>evaluate('Boolean('+panel+'?.textContent.includes('+JSON.stringify('Status: '+expectedStatus)+'))'),'Cancellation outcome missing: '+expectedStatus);
   assert.equal(await evaluate('Boolean('+panel+'?.querySelector("[data-testid^=xp-cancel-]"))'),false);
   console.log('XP_DISPOSABLE_BROWSER_CANCELLATION_PASS '+expectedStatus);
  }
 }
}finally{
 ws?.close();
 child?.kill();
 if(child&&child.exitCode===null&&child.signalCode===null)await new Promise(resolve=>child.once('exit',resolve));
 await vite.close();
 await rm(profile,{recursive:true,force:true});
}
