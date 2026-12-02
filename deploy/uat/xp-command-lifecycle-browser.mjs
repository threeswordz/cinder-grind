// Synthetic React/TanStack lifecycle regression. No API, database, cookies or grants.
// Run: node deploy/uat/xp-command-lifecycle-browser.mjs "$XP_BROWSER_BIN"
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';

const [chrome]=process.argv.slice(2);
assert.ok(chrome,'Provide a local Chromium executable');
const root=fileURLToPath(new URL('../../apps/web/',import.meta.url));
const resolve=createRequire(join(root,'package.json')).resolve;
const {createServer}=await import(pathToFileURL(resolve('vite')).href);
const profile=await mkdtemp(join(tmpdir(),'erp-xp-command-'));
const route='/__xp-command-lifecycle';
const modulePath=route+'.mjs';
const fixture=`
import {createElement as h,useState,useEffect} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {XpCommandBoundary,useXpCommand,useXpRead} from './src/xp/xp-ui-state';
const state={writes:[],saved:[],mounts:0,unmounts:0,reads:0,siblingWrites:0,sequence:0,invalidations:[]};
const outcome={status:'RUNNING'};
window.__xpLifecycle=outcome;
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
let nextRead=null,nextWrite=null;
const read=()=>{state.reads++;const gate=nextRead;nextRead=null;return gate?gate.promise:Promise.resolve({id:'synthetic-detail'});};
const work=key=>{state.writes.push(key);const gate=nextWrite;nextWrite=null;return gate?gate.promise:Promise.resolve({data:key});};
const button=(id,disabled,fn)=>h('button',{id,disabled,onClick:fn},id);
function Detail({scope}){
 const c=useXpCommand(scope,value=>state.saved.push(value));
 useEffect(()=>{state.mounts++;return ()=>{state.unmounts++;};},[]);
 return button('detail-write',c.locked,()=>{const key='request-'+(++state.sequence);c.send(()=>work(key),true);});
}
function Workspace({scope}){
 const c=useXpCommand(scope,()=>{});
 const q=useXpRead(scope,['detail'],read);
 return h('div',null,
  h('output',{id:'status'},JSON.stringify({busy:c.busy,uncertain:c.uncertain,canRetry:c.canRetry,locked:c.locked})),
  button('retry',!c.canRetry,c.retry),
  button('refresh',c.busy||!c.uncertain,()=>void c.refresh()),
  button('sibling',c.locked,()=>c.send(async()=>{state.siblingWrites++;return {data:null};})),
  q.data?h(Detail,{scope}):null);
}
function App(){
 const [scope,setScope]=useState('synthetic-actor-a');
 return h('div',null,button('switch-actor',false,()=>setScope('synthetic-actor-b')),
  h(XpCommandBoundary,{key:scope,scope},h(Workspace,{scope})));
}
const cache=new QueryClient();
const invalidate=cache.invalidateQueries.bind(cache);
cache.invalidateQueries=async (...args)=>{try{return await invalidate(...args);}finally{state.invalidations.push(args[0]?.queryKey?.[1]);}};
const root=createRoot(document.getElementById('root'));
root.render(h(QueryClientProvider,{client:cache},h(App)));
const el=id=>document.getElementById(id);
const status=()=>JSON.parse(el('status')?.textContent??'null');
const check=(value,label)=>{if(!value)throw Error(label);};
const until=async(fn,label)=>{for(let i=0;i<500;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw Error(label);};
const click=id=>{const b=el(id);check(b&&!b.disabled,'missing or disabled '+id);b.click();};
const equals=(a,b,label)=>check(JSON.stringify(a)===JSON.stringify(b),label);
async function run(){
 await until(()=>el('detail-write')&&!status().locked,'initial detail did not mount');
 // Acknowledged write, then protected read invalidation causes detail unmount.
 const firstRead=deferred();nextRead=firstRead;
 click('detail-write');
 await until(()=>!el('detail-write')&&status().busy&&state.unmounts===1,'refetch did not remove detail while busy');
 check(el('sibling').disabled&&el('retry').disabled,'sibling/retry unlocked during refetch');
 el('sibling').click();
 firstRead.reject(Error('synthetic read failure'));
 await until(()=>status().uncertain&&!status().busy,'failed refresh did not retain uncertainty');
 check(!status().canRetry&&el('retry').disabled&&el('sibling').disabled,'acknowledged write became replayable or sibling unlocked');
 equals(state.writes,['request-1'],'unexpected write count after acknowledged mutation');
 equals(state.saved,[],'saved callback fired before successful refresh');
 const recoveredRead=deferred();nextRead=recoveredRead;
 click('refresh');
 await until(()=>status().busy&&nextRead===null,'reconciliation did not start');
 check(el('sibling').disabled,'sibling unlocked during reconciliation');
 recoveredRead.resolve({id:'synthetic-detail'});
 await until(()=>el('detail-write')&&!status().locked&&state.saved.length===1,'acknowledged write did not reconcile');
 equals(state.saved,['request-1'],'saved callback lost or duplicated across unmount');
 equals(state.writes,['request-1'],'refresh replayed a successful write');
 check(state.mounts===2,'detail did not remount after recovery');
 // A lost write response retains the original replay-safe closure.
 const lost=deferred();nextWrite=lost;
 click('detail-write');
 await until(()=>status().busy&&state.writes.length===2,'write did not enter');
 check(el('sibling').disabled,'sibling not locked during write');
 el('sibling').click();lost.reject(Error('synthetic lost response'));
 await until(()=>status().canRetry&&!status().busy,'original request not retryable');
 const retryRead=deferred();nextRead=retryRead;
 click('retry');
 await until(()=>status().busy&&!el('detail-write'),'retry did not invalidate detail');
 equals(state.writes,['request-1','request-2','request-2'],'retry did not use original intent');
 check(el('sibling').disabled,'sibling unlocked during retry refresh');
 retryRead.resolve({id:'synthetic-detail'});
 await until(()=>el('detail-write')&&!status().locked&&state.saved.length===2,'retry did not reconcile');
 equals(state.saved,['request-1','request-2'],'retry callback incorrect');
 check(state.siblingWrites===0,'sibling mutation entered locked lane');
 // Actor retirement: a late result must not notify a new actor boundary.
 const late=deferred();nextWrite=late;click('detail-write');
 await until(()=>status().busy&&state.writes.length===4,'late write not started');
 click('switch-actor');
 await until(()=>el('detail-write')&&!status().locked,'new actor did not receive fresh lane');
 const oldInvalidations=state.invalidations.filter(x=>x==='synthetic-actor-a').length;
 late.resolve({data:'retired-actor-result'});
 await until(()=>state.invalidations.filter(x=>x==='synthetic-actor-a').length===oldInvalidations+1,'retired write invalidation did not settle');
 await new Promise(r=>setTimeout(r,0));
 equals(state.saved,['request-1','request-2'],'retired actor callback escaped boundary');
 check(!status().locked,'retired actor locked new actor');
 click('sibling');
 await until(()=>state.siblingWrites===1&&!status().locked,'new actor lane not usable');
 outcome.status='PASS';outcome.checks=['acknowledged-write-refresh-failure','detail-unmount-remount','original-intent-retry','sibling-write-lock','actor-retirement'];
}
run().catch(error=>{outcome.status='FAIL';outcome.error=String(error);});
`;
const vite=await createServer({
 root,configFile:false,define:{'import.meta.env.VITE_API_BASE_URL':JSON.stringify('/__xp-command-no-api')},server:{host:'127.0.0.1',port:0,hmr:false},
 plugins:[{name:'xp-command-lifecycle-fixture',
  configureServer(server){server.middlewares.use((req,res,next)=>{
   if(req.url!==route)return next();
   res.setHeader('Content-Type','text/html');
   res.end('<!doctype html><div id="root"></div><script type="module" src="'+modulePath+'"></script>');
  });},
  resolveId(id){if(id===modulePath)return join(root,modulePath);},
  load(id){if(id===join(root,modulePath))return fixture;}
 }],
});
let child,ws,sequence=0,stderr='',startupError;
const pending=new Map(),exceptions=[];
function send(method,params={}){
 return new Promise((resolve,reject)=>{
  const id=++sequence;
  const timer=setTimeout(()=>{pending.delete(id);reject(Error('Chromium timeout: '+method));},10000);
  pending.set(id,{resolve,reject,timer});
  ws.send(JSON.stringify({id,method,params}));
 });
}
async function until(fn,label){
 for(let i=0;i<300;i++){
  if(startupError)throw startupError;
  if(child&&(child.exitCode!==null||child.signalCode!==null))throw Error('Chromium exited: '+stderr);
  const result=await fn();if(result)return result;
  await sleep(100);
 }
 throw Error(label+' '+JSON.stringify(exceptions));
}
try{
 await vite.listen();
 const address=vite.httpServer.address();assert.ok(address&&typeof address==='object');
 const origin='http://127.0.0.1:'+address.port;
 const credentialStore=process.platform==='darwin'?['--use-mock-keychain']:process.platform==='linux'?['--password-store=basic']:[];
 child=spawn(chrome,['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--no-proxy-server',...credentialStore,
  '--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],
  {stdio:['ignore','ignore','pipe'],env:{PATH:process.env.PATH,HOME:profile}});
 child.on('error',error=>{startupError=error;});
 child.stderr.on('data',data=>{stderr=(stderr+data).slice(-3000);});
 const port=await until(async()=>{try{return Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{return 0;}},'Chromium debugger unavailable');
 const tabs=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
 const tab=tabs.find(entry=>entry.type==='page');assert.ok(tab?.webSocketDebuggerUrl);
 ws=new WebSocket(tab.webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
 ws.addEventListener('message',event=>{
  const message=JSON.parse(event.data);
  if(message.method==='Runtime.exceptionThrown')exceptions.push(message.params.exceptionDetails.text);
  const request=pending.get(message.id);if(!request)return;
  clearTimeout(request.timer);pending.delete(message.id);
  if(message.error)request.reject(Error(message.error.message));else request.resolve(message.result);
 });
 ws.addEventListener('close',()=>{for(const [id,request] of pending){clearTimeout(request.timer);pending.delete(id);request.reject(Error('Chromium debugger closed'));}});
 await send('Runtime.enable');await send('Page.enable');
 await send('Page.navigate',{url:origin+route});
 const result=await until(async()=>{
  const evaluated=await send('Runtime.evaluate',{expression:'window.__xpLifecycle',returnByValue:true});
  const value=evaluated.result.value;return value&&value.status!=='RUNNING'?value:null;
 },'XP lifecycle fixture did not finish');
 assert.equal(result.status,'PASS',result.error);
 assert.deepEqual(result.checks,['acknowledged-write-refresh-failure','detail-unmount-remount','original-intent-retry','sibling-write-lock','actor-retirement']);
 console.log('XP_COMMAND_LIFECYCLE_BROWSER_PASS '+JSON.stringify(result.checks));
}finally{
 ws?.close();
 if(child?.pid&&child.exitCode===null&&child.signalCode===null){
  const exited=new Promise(resolve=>child.once('exit',resolve));child.kill();await exited;
 }
 await vite.close();await rm(profile,{recursive:true,force:true});
}
