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
import {XpCommandBoundary,useXpCommand,useXpRead,xpUiScope} from './src/xp/xp-ui-state';
import {XpPurchaseOrdersPanel} from './src/xp/XpPurchaseOrdersPanel';
import {XpReceivingPanel} from './src/xp/XpReceivingPanel';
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
async function businessWorkflows(){
 const lines=[
  {id:'line-a',lineNo:1,projectId:'a',projectCode:'A',projectName:'Project A',lineType:'MATERIAL',materialId:'sand',materialCode:'SAND',description:'Sand',quantity:'18.0000',uomId:'bag',uomCode:'bag',unitPrice:'1.0000',amount:'18.00000000',wbsId:null,costCodeId:null,remarks:null,receivedQuantity:'10.0000',remainingReceiptQuantity:'8.0000'},
  {id:'line-b',lineNo:2,projectId:'b',projectCode:'B',projectName:'Project B',lineType:'MATERIAL',materialId:'sand',materialCode:'SAND',description:'Sand',quantity:'2.0000',uomId:'bag',uomCode:'bag',unitPrice:'1.0000',amount:'2.00000000',wbsId:null,costCodeId:null,remarks:null,receivedQuantity:'0.0000',remainingReceiptQuantity:'2.0000'},
 ];
 let order={id:'synthetic-po',poNumber:'XP-TEST',currencyCode:'THB',supplierId:'supplier',revisionNo:0,updatedAt:'2026-12-01T00:00:00Z',isLatest:true,isCurrentApproved:false,submittedAt:null,cancelledAt:null,approvalState:null,lines,
  remarks:null,deliveryLocation:null,deliveryContact:null,deliveryTerms:null,paymentTerms:null,creditTerms:null,discountAmount:null,freightAmount:null,additionalChargeAmount:null,vatRatePercent:null,supplierQuoteExceptionReason:null};
 const actor={userId:'buyer',companyId:'company',permissions:['procurement.po.view','procurement.po.edit','procurement.po.submit','procurement.po.revise'],roleCodes:['PROCUREMENT_OFFICER']};
 const receiver={...actor,userId:'receiving',permissions:['procurement.po.view','inventory.receiving.view','inventory.receipt.view','inventory.receiving.capture','inventory.receiving.link_po','documents.document.view']};
 const procure='/xp/procurement',inventory='/xp/inventory',orderPath=procure+'/orders/'+order.id;
 const nativeFetch=window.fetch.bind(window);
 const calls=[],dispatches=[];
 let revision=null,cancellation=null;
 let nextOrderRead=null,nextReceiptWrite=null,denyOrder=false;
 window.fetch=async (resource,init)=>{
  const url=new URL(resource,location.origin);
  const prefix='/__xp-command-no-api';
  if(!url.pathname.startsWith(prefix))return nativeFetch(resource,init);
  const path=url.pathname.slice(prefix.length),method=init?.method??'GET';
  const data=(value,status=200)=>Response.json({data:value},{status});
  if(path==='/auth/csrf')return data({csrfToken:'synthetic'});
  if(path===procure+'/orders')return data({items:[order,...(revision?[revision]:[])].map(record=>({...record,number:record.poNumber})),nextCursor:null});
  if(path===orderPath&&method==='GET'){
   const gate=nextOrderRead;nextOrderRead=null;
   if(gate)return gate.promise;
   return denyOrder?data(null,403):data(order);
  }
  if(path===orderPath&&method==='PATCH'){
   const payload=JSON.parse(init.body);calls.push({path,payload});
   order={...order,...payload.header,updatedAt:'2026-12-01T00:02:00Z'};
   return data({id:order.id,updatedAt:order.updatedAt});
  }
  if(path===orderPath+'/submit'){
   const payload=JSON.parse(init.body);calls.push({path,payload});
   order={...order,submittedAt:'2026-12-01T00:03:00Z',approvalState:'SUBMITTED'};
   return data({id:order.id});
  }
  if(path===orderPath+'/dispatch'){
   if(method==='GET')return data(dispatches);
   const payload=JSON.parse(init.body);calls.push({path,payload});
   dispatches.push({...payload,id:'dispatch-'+dispatches.length,recordedAt:'2026-12-01T01:00:00Z',attachment:null});
   return data({id:dispatches.at(-1).id});
  }
  if(path===orderPath+'/cancellation-case')return data({case:cancellation,expectedPreviousEventId:null,allowedActions:cancellation?[]:['PROPOSE'],canRequestFinalization:false});
  if(path===orderPath+'/cancellation-case/events'){
   const payload=JSON.parse(init.body);calls.push({path,payload});
   cancellation={status:'PM_PENDING',version:1};
   return data({id:'cancel-case'});
  }
  if(path===orderPath+'/revise'){
   const payload=JSON.parse(init.body);calls.push({path,payload});
   order={...order,isLatest:false};
   revision={...order,id:'synthetic-revision',revisionNo:1,isLatest:true,isCurrentApproved:false,submittedAt:null,approvalState:null};
   return data({id:revision.id});
  }
  if(path===procure+'/orders/synthetic-revision')return data(revision);
  if(path===procure+'/allocation-projects'||path==='/inventory/receiving/projects')return data([]);
  if(path==='/procurement/po-workflow-options')return data([{id:'flow-id',workflowName:'PO workflow',workflowCode:'PO'}]);
  if(path.endsWith('/po-options'))return data({wbs:[],costCodes:[]});
  if(path===inventory+'/orders/'+order.id+'/roots')return data([]);
  if(path==='/inventory/receiving/projects/a/choices/warehouses')return data({items:[{id:'site',projectId:'a',warehouseName:'Site A'},{id:'central',projectId:null,warehouseName:'Central warehouse'}],nextCursor:null});
  if(path===inventory+'/roots'&&method==='POST'){
   const payload=JSON.parse(init.body);calls.push({path,payload});
   const gate=nextReceiptWrite;nextReceiptWrite=null;
   if(gate)return gate.promise;
   order={...order,lines:[{...lines[0],receivedQuantity:'18.0000',remainingReceiptQuantity:'0.0000'},{...lines[1],receivedQuantity:'2.0000',remainingReceiptQuantity:'0.0000'}]};
   return data({id:'saved-root'});
  }
  throw Error('Unexpected fixture request '+method+' '+path);
 };
 const render=(Panel,who)=>root.render(h(QueryClientProvider,{client:cache},h(Panel,{actor:who})));
 const testId=id=>document.querySelector('[data-testid="'+id+'"]');
 const buttonText=text=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
 const input=(label,index=0)=>[...document.querySelectorAll('label')].filter(l=>l.textContent===label&&l.control instanceof HTMLInputElement)[index]?.control;
 const setInput=(field,value)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,value);field.dispatchEvent(new Event('input',{bubbles:true}));};
 const enter=(label,value,index)=>{const field=input(label,index);check(field,'No input for '+label);setInput(field,value);};
 const combo=label=>[...document.querySelectorAll('[role=combobox]')].find(e=>e.parentElement.parentElement.querySelector('label')?.textContent===label);
 const pick=async(label,value)=>{
  await until(()=>combo(label)&&combo(label).getAttribute('aria-disabled')!=='true','No enabled select for '+label);
  const select=combo(label);
  select.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));
  const option=()=>[...document.querySelectorAll('[role=option]')].find(e=>e.textContent.trim()===value);
  await until(option,'No option '+value);option().click();
  await until(()=>!document.querySelector('[role=listbox]'),'Select did not close');
 };
 const refresh=(who,key)=>cache.invalidateQueries({queryKey:['xp',xpUiScope(who),...key]});
 render(XpPurchaseOrdersPanel,actor);
 await until(()=>testId('xp-order-'+order.id),'Order list did not load');
 testId('xp-order-'+order.id).click();
 await until(()=>input('Delivery location')&&combo('Approval workflow'),'Draft did not load');
 check(!combo('Record external dispatch'),'Unapproved draft showed dispatch controls');
 enter('Delivery location','unsaved delivery');
 await until(()=>testId('xp-save-draft')&&!testId('xp-save-draft').disabled,'Editing did not enable save');
 check(testId('xp-submit-draft').disabled,'Unsaved draft enabled submission');
 const pending=deferred();nextOrderRead=pending;
 const loading=refresh(actor,['order',order.id]);
 await until(()=>!input('Delivery location'),'Pending read exposed the protected form');
 pending.resolve(Response.json({data:null},{status:503}));await loading;
 check(!input('Delivery location'),'Failed read exposed the protected form');
 await refresh(actor,['order',order.id]);
 await until(()=>input('Delivery location')?.value==='unsaved delivery','Refresh lost the unsaved draft');
 check(testId('xp-submit-draft').disabled,'Refreshed unsaved draft enabled submission');
 order={...order,updatedAt:'2026-12-01T00:01:00Z',deliveryLocation:'server edit'};
 await refresh(actor,['order',order.id]);
 await until(()=>buttonText('Discard unsaved edits'),'Changed version did not raise conflict');
 check(!input('Delivery location')&&!testId('xp-submit-draft')&&!testId('xp-save-draft'),'Stale draft exposed fields or commands');
 buttonText('Discard unsaved edits').click();
 await until(()=>input('Delivery location')?.value==='server edit','Discard failed to load current draft');
 enter('Delivery location','staged before denial');
 await until(()=>input('Delivery location')?.value==='staged before denial'&&!testId('xp-save-draft').disabled,'Second local edit did not enable save');
 denyOrder=true;await refresh(actor,['order',order.id]);
 await until(()=>!input('Delivery location'),'Denied read exposed protected edits');
 denyOrder=false;await refresh(actor,['order',order.id]);
 await until(()=>input('Delivery location')?.value==='server edit','Denied state retained protected edits');
 enter('Delivery location','saved delivery');
 await until(()=>!testId('xp-save-draft').disabled,'Current edit did not enable save');
 testId('xp-save-draft').click();
 await until(()=>input('Delivery location')?.value==='saved delivery'&&testId('xp-save-draft')?.disabled,'Save did not synchronize refreshed draft');
 equals(calls[0].payload.expectedUpdatedAt,'2026-12-01T00:01:00Z','Save used an outdated version');
 await pick('Approval workflow','PO workflow');
 await until(()=>testId('xp-submit-draft')&&!testId('xp-submit-draft').disabled,'Saved two-Project draft did not enable submit');
 testId('xp-submit-draft').click();
 await until(()=>!testId('xp-submit-draft')&&document.body.textContent.includes('SUBMITTED'),'Submit did not refresh state');
 equals(calls[1].payload.expectedUpdatedAt,'2026-12-01T00:02:00Z','Submit used an outdated version');

 order={...order,approvalState:'APPROVED',isCurrentApproved:true};
 await refresh(actor,['order',order.id]);
 await until(()=>document.body.textContent.includes('Current commitment before order-level adjustments and VAT · THB 20.00000000'),'Current commitment did not reconcile');
 check(document.body.textContent.includes('A · Project A · THB 18.00000000')&&document.body.textContent.includes('B · Project B · THB 2.00000000'),'Project commitments did not reconcile');
 await until(()=>input('Recipient')&&testId('xp-cancel-PROPOSE'),'Approved order did not expose buyer actions');
 enter('Recipient','supplier@example.test');enter('Evidence reference','sent email');
 await until(()=>!buttonText('Record external dispatch').disabled,'Dispatch intent not enabled');
 buttonText('Record external dispatch').click();
 await until(()=>document.body.textContent.includes('DISPATCH · EMAIL · supplier@example.test · sent email'),'Manual dispatch history did not reconcile');
 equals(calls[2].payload.kind,'DISPATCH','Manual dispatch did not record the intended action');
 check(testId('xp-cancel-PROPOSE')?.disabled&&!testId('xp-cancel-finalize'),'Cancellation without a reason or approval was available');
 const cancellationNote=()=>testId('xp-cancellation-case')?.querySelector('input');
 await until(()=>cancellationNote()&&!cancellationNote().disabled,'Cancellation form did not finish refreshing');
 setInput(cancellationNote(),'Synthetic cancellation request');
 await until(()=>testId('xp-cancel-PROPOSE')&&!testId('xp-cancel-PROPOSE').disabled,'Cancellation proposal not enabled');
 testId('xp-cancel-PROPOSE').click();
 await until(()=>document.body.textContent.includes('Pending Project Manager'),'Cancellation proposal did not reconcile');
 check(!testId('xp-cancel-finalize')&&testId('xp-approved-pdf'),'Proposal acted as final cancellation');
 equals(calls[3].payload.action,'PROPOSE','Cancellation did not preserve the workflow action');
 await until(()=>input('Reason')&&!input('Reason').disabled,'Revision form did not finish refreshing');
 enter('Reason','Revise delivery terms');
 await until(()=>!buttonText('Create revision').disabled,'Revision not enabled');
 buttonText('Create revision').click();
 await until(()=>input('Delivery location')&&document.body.textContent.includes('XP-TEST · Revision 1'),'Revision did not open the new draft');
 equals(calls[4].payload.expectedUpdatedAt,order.updatedAt,'Revision did not bind current version');
 check(!combo('Record external dispatch'),'Unapproved revision showed dispatch controls');
 testId('xp-order-'+order.id).click();
 await until(()=>testId('xp-approved-pdf')&&document.body.textContent.includes('THB 20.00000000'),'Pending revision replaced the current approved commitment');
 render(XpReceivingPanel,receiver);
 await until(()=>combo('Consolidated purchase orders')?.getAttribute('aria-disabled')!=='true'&&combo('Consolidated purchase orders'),'Receiving order list did not load');
 await pick('Consolidated purchase orders','XP-TEST · Revision 0');
 const capture=()=>testId('xp-capture-delivery');
 const allocation=letter=>[...document.querySelectorAll('label')].find(l=>l.textContent.startsWith(letter+' · Project '+letter+' · Sand'))?.querySelector('input[type=checkbox]');
 await until(()=>allocation('A')&&allocation('B'),'Receiving allocations did not load');
 allocation('A').click();
 await until(()=>combo('Warehouse')?.getAttribute('aria-disabled')!=='true'&&combo('Warehouse'),'Warehouse choices did not load');
 await pick('Warehouse','Site A');
 allocation('B').click();
 await until(()=>combo('Warehouse')&&!combo('Warehouse').textContent.includes('Site A'),'Cross-Project delivery allowed a site warehouse');
 await pick('Warehouse','Central warehouse');
 for(const [index,qty] of [[0,'8'],[1,'2'],[2,'11']]){
  enter('Observed quantity',qty,index);enter('Accepted quantity',qty,index);
 }
 enter('Condition note','Project A delivery',0);enter('Condition note','Project B delivery',1);
 enter('Receiver','Synthetic receiver');enter('Reason','Synthetic partial delivery');
 check(capture().disabled,'Physical total mismatch allowed capture');
 enter('Observed quantity','10',2);enter('Accepted quantity','10',2);
 await until(()=>capture()&&!capture().disabled,'Reconciled receiving form did not enable capture');
 const orderPending=deferred();nextOrderRead=orderPending;
 const refreshing=refresh(receiver,['order',order.id]);
 await until(()=>!capture(),'Pending protected PO briefly exposed receiving controls');
 orderPending.resolve(Response.json({data:order}));await refreshing;
 await until(()=>capture()&&!capture().disabled,'Receiving selection or totals lost across refresh');
 const lostReceipt=deferred();nextReceiptWrite=lostReceipt;
 capture().click();
 await until(()=>calls.length===6,'Capture did not enter');
 check(capture().disabled,'Capture available during in-flight write');
 capture().click();
 lostReceipt.reject(Error('Synthetic lost capture response'));
 await until(()=>buttonText('Retry exact command')&&!buttonText('Retry exact command').disabled,'Capture lost retry intent');
 buttonText('Retry exact command').click();
 await until(()=>calls.length===7&&capture()?.disabled&&!allocation('A')?.checked,'Reconciled receipt form was not reset');
 equals(calls[5],calls[6],'Capture retry changed the original request body');
 equals(calls[6].payload.warehouseId,'central','Capture used the wrong warehouse');
 equals(calls[6].payload.allocations.map(a=>a.goodQuantity),['8','2'],'Capture lost the partial allocations');
 await until(()=>document.body.textContent.includes('Remaining to receive: 0.0000 bag'),'Receiving refresh did not show posted remaining capacity');
}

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
 await businessWorkflows();
 outcome.status='PASS';outcome.checks=['acknowledged-write-refresh-failure','detail-unmount-remount','original-intent-retry','sibling-write-lock','actor-retirement','draft-refresh-and-denial','stale-draft-blocked','current-commitment','approved-dispatch-cancellation-and-revision','receiving-selection-and-replay'];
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
 assert.deepEqual(result.checks,['acknowledged-write-refresh-failure','detail-unmount-remount','original-intent-retry','sibling-write-lock','actor-retirement','draft-refresh-and-denial','stale-draft-blocked','current-commitment','approved-dispatch-cancellation-and-revision','receiving-selection-and-replay']);
 console.log('XP_COMMAND_LIFECYCLE_BROWSER_PASS '+JSON.stringify(result.checks));
}finally{
 ws?.close();
 if(child?.pid&&child.exitCode===null&&child.signalCode===null){
  const exited=new Promise(resolve=>child.once('exit',resolve));child.kill();await exited;
 }
 await vite.close();await rm(profile,{recursive:true,force:true});
}
