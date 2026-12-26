// Actual React/MUI browser interactions against synthetic transport only.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {HrSiteAttendancePanel} from '/src/hr/HrSiteAttendancePanel.tsx';
import {HrWorkspace} from '/src/hr/HrWorkspace.tsx';
import {setCsrfToken} from '/src/api/client.ts';

const id=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const company=id('1'), other=id('2'), project=id('3'), target=id('4'), worker=id('5'), officeWorker=id('6'), batch=id('7'), officeBatch=id('8'), allocationId=id('9');
const period='2026-11-16', workDate='2026-11-20';
const site='/hr/projects/'+project+'/attendance/'+period;
const companyRoute='/hr/companies/'+company;
const review=companyRoute+'/projects/'+project+'/attendance/'+period;
const office=companyRoute+'/office-attendance/'+period;
const allocationRoute=companyRoute+'/projects/'+project+'/attendance-allocations';
const workerView={id:worker,employeeCode:'SITE-SYN',employeeName:'Synthetic worker'};
const projectView={id:project,projectCode:'SEND',projectName:'Sending site'};
const targetView={id:target,projectCode:'SMALL',projectName:'Small job'};
const staffPermissions=['hr.employment.view','hr.attendance.review','hr.attendance.correct','hr.attendance.office.manage','hr.attendance.allocation.manage'];
const choices=[
 {id:company,companyCode:'SYN-A',companyName:'Synthetic A',categories:['employment'],permissions:staffPermissions},
 {id:other,companyCode:'SYN-B',companyName:'Synthetic B',categories:['employment'],permissions:['hr.employment.view']},
];
const check=(v,m)=>{if(!v)throw Error(m);};
const same=(a,b,m)=>check(JSON.stringify(a)===JSON.stringify(b),m);
const page=items=>({items,nextAfter:null});
const reply=(data,status=200)=>new Response(JSON.stringify(status<400?{data}:{code:'SYNTHETIC_DENIAL',detail:'Fixture denial'}),{status,headers:{'content-type':'application/json'}});
let history=[],officeSnapshot=null,allocation=null,actor='site',requests=[],returnAttempts=[],returnBadReceipt=true,returnWrongIdentity=true,previewCalls=0,officeSaves=0;
let transportError='';
const current=()=>history.at(-1)??null;
const projectScope=()=>({id:batch,projectId:project,periodStart:period});
const lineView=l=>({...l,employee:{employeeCode:workerView.employeeCode,employeeName:workerView.employeeName},allocation:l.allocationId?{targetCompanyId:other,targetProjectId:target}:null,privateSentinel:'PRIVATE_SENTINEL_NOT_VISIBLE'});
const send=(state,action,reason,lines)=>{const next={...projectScope(),version:history.length+1,state,action,reason:reason??null,createdAt:'2026-11-29T00:00:00Z',lines};history.push(structuredClone(next));return next;};
window.fetch=async(url,options={})=>{
 try{
  const parsed=new URL(String(url),location.href), p=parsed.pathname.replace('/api/v1',''), method=options.method??'GET';
  if(p==='/auth/csrf')return reply({csrfToken:'synthetic-csrf'});
  if(method==='POST')check(new Headers(options.headers).get('X-CSRF-Token')==='synthetic-csrf','Missing CSRF');
  const body=method==='POST'?JSON.parse(String(options.body)):null;
  if(p==='/hr/companies'&&actor==='hr')return reply(choices);
  if(p===companyRoute+'/employees'&&actor==='hr')return reply({items:[],nextCursor:null});
  if(p==='/hr/attendance/site-projects'&&actor.startsWith('site'))return reply(page([projectView]));
  if(p==='/hr/projects/'+project+'/attendance-roster/'+period||p==='/hr/projects/'+project+'/attendance-roster/'+workDate){
    check(actor==='site','Read-only actor attempted roster');return reply(page([workerView]));
  }
  if(p===site+'/allocations'&&actor==='site')return reply([]);
  if(p===companyRoute+'/attendance-review-projects'&&actor==='hr')return reply(page([projectView]));
  if(p===review+'/history'&&actor==='hr')return reply({items:history.slice().reverse().map(({version,state,action,reason,createdAt})=>({version,state,action,reason,createdAt})),nextBefore:null});
  if(p.startsWith(review+'/history/')&&actor==='hr')return reply(history.find(x=>x.version===Number(p.split('/').at(-1)))??null);
  if((p===site&&actor.startsWith('site')||p===review&&actor==='hr')&&method==='GET')return reply(current());
  if((p===site||p===review)&&method==='POST'){
    check(body.expectedVersion===(current()?.version??0),'Wrong attendance version');
    check(typeof body.requestId==='string'&&body.requestId.length===36,'Missing request identity');
    requests.push({actor,body:structuredClone(body)});
    if(body.action==='RETURN'){
      check(actor==='hr'&&current().state==='SUBMITTED'&&body.reason==='Synthetic return','Wrong return');
      returnAttempts.push(body.requestId);
      if(returnBadReceipt){returnBadReceipt=false;return reply({id:batch,version:99},201);}
      if(returnWrongIdentity){returnWrongIdentity=false;return reply({id:officeBatch,version:current().version+1},201);}
      const next=send('RETURNED','RETURN',body.reason,current().lines);
      return reply({id:batch,version:next.version},201);
    }
    if(body.action==='CREATE'||body.action==='EDIT'||body.action==='HR_CORRECT'){
      const expectedState=body.action==='CREATE'?'DRAFT':body.action==='EDIT'?'RETURNED':'SUBMITTED';
      check(body.action==='HR_CORRECT'?actor==='hr'&&current().state==='SUBMITTED':actor==='site','Wrong maker');
      check(body.lines.length===1&&body.lines[0].employeeId===worker&&body.lines[0].workDate===workDate,'Wrong worker/day');
      check(body.lines[0].allocationId===null,'Unexpected allocation');
      if(body.action!=='CREATE')check(Boolean(body.reason),'Missing reason');
      const next=send(expectedState,body.action,body.reason,body.lines.map(lineView));
      return reply({id:batch,version:next.version},201);
    }
    check(actor==='site'&&(body.action==='SUBMIT'&&current().state==='DRAFT'||body.action==='RESUBMIT'&&current().state==='RETURNED'),'Wrong submit actor/state');
    check(!('lines' in body),'Submit unexpectedly changes lines');
    const next=send('SUBMITTED',body.action,null,current().lines);
    return reply({id:batch,version:next.version},201);
  }
  if(p===companyRoute+'/attendance-allocation-projects'&&actor==='hr')return reply(page([{...projectView,isActive:true}]));
  if(p==='/hr/companies/'+other+'/attendance-allocation-projects'&&actor==='hr')return reply(page([{...targetView,isActive:true}]));
  if(p===allocationRoute&&actor==='hr'){
    if(method==='GET'){
      check(parsed.searchParams.get('targetCompanyId')===other&&parsed.searchParams.get('targetProjectId')===target,'Wrong allocation pair query');
      return reply(page(allocation?[allocation]:[]));
    }
    check(body.targetCompanyId===other&&body.targetProjectId===target,'Wrong allocation target');
    if(body.action==='CREATE'){
      check(!allocation&&body.validFrom===period&&body.validThrough===workDate&&body.authorizationReference==='Synthetic authorization','Wrong allocation creation');
      allocation={id:allocationId,sourceCompanyId:company,sourceProjectId:project,targetCompanyId:other,targetProjectId:target,validFrom:period,validThrough:workDate,revokedAt:null};
      return reply({id:allocationId,version:1},201);
    }
    check(body.action==='REVOKE'&&body.allocationId===allocationId&&body.authorizationReference==='Synthetic revocation'&&!allocation.revokedAt,'Wrong allocation revocation');
    allocation={...allocation,revokedAt:'2026-11-29T00:00:00Z'};
    return reply({id:allocationId,version:2},201);
  }
  if(p===office&&method==='GET'&&actor==='hr')return reply(officeSnapshot);
  if(p===office+'/preview'&&method==='POST'&&actor==='hr'){
    previewCalls++;check(body.expectedVersion===0,'Wrong preview version');
    same(body.mapping,{employeeCode:'Worker',workDate:'Date',startTime:'In',endTime:'Out',workType:'Work'},'Incorrect column map');
    check(body.csv.includes('SITELESS,2026-11-20,08:00,12:30,Office import'),'Wrong mapped file');
    return reply({expectedVersion:0,lines:[{employeeId:officeWorker,workDate,startMinute:480,endMinute:750,workType:'Office import'}]},201);
  }
  if(p===office&&method==='POST'&&actor==='hr'){
    officeSaves++;check(body.expectedVersion===0&&body.reason==='Synthetic office import'&&body.lines.length===1&&body.lines[0].employeeId===officeWorker&&body.lines[0].endMinute===750,'Incorrect confirmed office snapshot');
    officeSnapshot={id:officeBatch,projectId:null,periodStart:period,version:1,state:'SUBMITTED',action:'OFFICE_SAVE',lines:body.lines.map(l=>({...l,employee:{employeeCode:'SITELESS',employeeName:'Synthetic office worker'}}))};
    return reply({id:officeBatch,version:1},201);
  }
  if(/^\/hr\/companies\/[^/]+\/deadlines$/.test(p)&&method==='GET')return reply({today:'2026-01-01',canManage:true,due:[],later:[],missingEnd:[],people:[],closed:[]});
  throw Error('Unexpected synthetic transport '+actor+' '+method+' '+p);
 }catch(e){transportError=String(e);return reply(null,500);}
};
const root=createRoot(document.getElementById('root'));
let client=null,mountId=0;
const pause=(ms=40)=>new Promise(resolve=>setTimeout(resolve,ms));
const text=()=>document.getElementById('root').textContent??'';
async function until(fn,msg){for(let i=0;i<180;i++){if(transportError)throw Error(transportError);if(fn())return;await pause();}throw Error(msg);}
function mount(kind){
 actor=kind;client?.clear();client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});setCsrfToken(null);
 const user={id:kind==='hr'?id('a'):id('b'),companyId:company,email:'synthetic@example.invalid',displayName:'Synthetic actor',roleCodes:[],permissions:kind==='hr'?staffPermissions:kind==='site'?['hr.attendance.site.view','hr.attendance.site.manage']:['hr.attendance.site.view']};
 root.render(<QueryClientProvider key={++mountId} client={client}>{kind==='hr'?<HrWorkspace user={user}/>:<HrSiteAttendancePanel user={user}/>}</QueryClientProvider>);
}
const panels=title=>[...document.querySelectorAll('h6')].filter(n=>n.textContent===title).map(n=>n.closest('.MuiPaper-root')).filter(Boolean);
const panel=title=>panels(title)[0];
const siteTitle='Site attendance', reviewTitle='Site attendance review', allocationTitle='Attendance allocation administration', officeTitle='Office attendance';
const labelled=(n,label)=>(n.getAttribute('aria-labelledby')??'').split(' ').some(id=>document.getElementById(id)?.textContent===label);
// The site Project Select is enabled while its query is still pending. Wait
// for the exact scoped query item before opening the real MUI menu; never
// set Select values or inject options directly.
const normalized=value=>(value??'').replace(/\s+/g,' ').trim();
const choiceQueries=prefix=>client.getQueryCache().findAll({queryKey:[prefix]});
const choiceItems=q=>Array.isArray(q.state.data)?q.state.data:(q.state.data?.items??[]);
const choiceReady=(prefix,itemId)=>choiceQueries(prefix).some(q=>
 q.state.status==='success'&&q.state.fetchStatus==='idle'&&choiceItems(q).some(item=>item.id===itemId));
// The wall-clock Chromium runner delivers trusted pointer input to a real DOM
// node. Only the test harness uses this bridge; no application state is set.
let inputSerial=0;
async function trustedClick(el){
 check(el?.isConnected,'Trusted click target disconnected');
 const id=++inputSerial;
 window.__hr02Input={id,node:el,done:false,error:null};
 await until(()=>window.__hr02Input?.id===id&&window.__hr02Input.done,'Trusted Chromium input timed out');
 const error=window.__hr02Input.error;
 delete window.__hr02Input;
 check(!error,'Trusted Chromium input failed: '+error);
}
// A successful query with duplicate observers is not a valid mounted HR
// review surface. Detect the previous duplicate-key reconciliation defect,
// rather than allowing a first-match selector to target an orphaned DOM node.
function assertReviewIdentity(){
 const titles=[officeTitle,reviewTitle,allocationTitle];
 const counts=titles.map(title=>({title,count:panels(title).length}));
 const scoped=choiceQueries('hr02-review-projects').map(q=>({key:q.queryKey,observers:q.getObserversCount()}));
 const projects=panels(reviewTitle).flatMap(p=>[...p.querySelectorAll('[role=combobox]')].filter(n=>labelled(n,'Project')));
 check(counts.every(p=>p.count===1)&&projects.length===1&&scoped.length===1&&scoped[0].observers===1,
  'HR attendance sibling identity regression: '+JSON.stringify({counts,projectSelectors:projects.length,scoped}));
}
async function choose(title,label,value,source=null){
 const picker=()=>[...(panel(title)?.querySelectorAll('[role=combobox]')??[])].find(n=>labelled(n,label));
 const enabled=()=>picker()&&picker().getAttribute('aria-disabled')!=='true';
 const ready=()=>!source||choiceReady(source[0],source[1]);
 const reviewProject=title===reviewTitle&&label==='Project';
 const interaction=[];
 const started=performance.now();
 const record=(step,details={})=>{if(interaction.length<120)interaction.push({ms:Math.round(performance.now()-started),step,...details});};
 const describe=el=>el?{
  connected:el.isConnected,tag:el.tagName,tabIndex:el.tabIndex,ariaDisabled:el.getAttribute('aria-disabled'),
  ariaExpanded:el.getAttribute('aria-expanded'),controls:el.getAttribute('aria-controls'),
  disabledClass:!!el.closest('.Mui-disabled'),focused:document.activeElement===el,
  value:normalized(el.textContent),rect:{width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height}
 }:null;
 const keyboardReady=el=>!!el&&el.isConnected&&el.tabIndex===0&&el.getAttribute('aria-disabled')!=='true'
  &&!el.closest('.Mui-disabled')&&el.getBoundingClientRect().width>0&&el.getBoundingClientRect().height>0;
 // MUI portals menus outside the panel. Resolve only this combobox's
 // listbox, not a different mounted/closing menu.
 const menu=()=>{
  const el=picker(),controls=el?.getAttribute('aria-controls');
  return el?.getAttribute('aria-expanded')==='true'&&controls?document.getElementById(controls):null;
 };
 const options=()=>[...(menu()?.querySelectorAll('[role=option]')??[])];
 const option=()=>options().find(n=>normalized(n.textContent)===value&&n.getAttribute('aria-disabled')!=='true');
 const diagnostic=()=>JSON.stringify({
  actor,panel:title,selector:label,expected:value,expanded:picker()?.getAttribute('aria-expanded'),
  controls:picker()?.getAttribute('aria-controls'),
  options:options().map(n=>({label:normalized(n.textContent),disabled:n.getAttribute('aria-disabled')})),
  visibleListboxes:[...document.querySelectorAll('[role=listbox]')].map(n=>({id:n.id,options:[...n.querySelectorAll('[role=option]')].map(o=>normalized(o.textContent))})),
  queries:source?choiceQueries(source[0]).map(q=>({key:q.queryKey,status:q.state.status,fetchStatus:q.state.fetchStatus,observers:q.getObserversCount(),ids:choiceItems(q).map(item=>item.id)})):[],
  interaction,element:describe(picker()),activeElement:document.activeElement?.outerHTML.slice(0,500),
  transportError
 });
 // Trace committed DOM changes, including transient opens and removals,
 // query refetches and focus/input chronology. Observe, never alter state.
 const eventTypes=['focusin','focusout','pointerdown','mousedown','pointerup','mouseup','click','keydown','keyup'];
 const onEvent=e=>{
  const node=e.target;
  if(node instanceof Element&&(panel(title)?.contains(node)||node.closest('[role=listbox]')||node.closest('[role=option]')))
   record(e.type,{trusted:e.isTrusted,key:e.key??null,role:node.getAttribute('role'),id:node.id,element:describe(picker())});
 };
 const observer=new MutationObserver(records=>{
  for(const m of records){
   if(m.type==='attributes'&&m.target instanceof Element&&m.target.getAttribute('role')==='combobox'&&labelled(m.target,label)&&panel(title)?.contains(m.target))
    record('attribute:'+m.attributeName,{old:m.oldValue,now:m.target.getAttribute(m.attributeName),element:describe(picker())});
   if(m.type==='childList'){
    const changed=[...m.addedNodes,...m.removedNodes].filter(n=>n instanceof Element&&(n.matches('[role=listbox],[role=combobox]')||n.querySelector('[role=listbox],[role=combobox]')));
    if(changed.length)record('menu-or-combobox-tree-change',{added:m.addedNodes.length,removed:m.removedNodes.length,element:describe(picker()),listboxes:[...document.querySelectorAll('[role=listbox]')].map(n=>n.id)});
   }
  }
 });
 let unsubscribe=()=>{};
 if(reviewProject){
  eventTypes.forEach(type=>document.addEventListener(type,onEvent,true));
  observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeOldValue:true,attributeFilter:['aria-expanded','aria-controls','aria-disabled','tabindex']});
  unsubscribe=client.getQueryCache().subscribe(event=>{
   if(event.query?.queryKey[0]===source?.[0])record('query:'+event.type,{status:event.query.state.status,fetchStatus:event.query.state.fetchStatus});
  });
 }
 try{
  await until(()=>enabled()&&ready(),'Selector or exact scoped query item not ready');
  await pause(80);
  await until(()=>enabled()&&ready(),'Selector or scoped query changed before open');
  if(reviewProject){
   assertReviewIdentity();
   // Job 141227761536: synthetic ArrowDown was consumed, but no listbox
   // opened under dump-dom virtual time. Use a trusted pointer gesture
   // on a stable current element with real browser scheduling instead.
   let stable=null;
   await until(()=>{
    const el=picker();
    if(!ready()||!keyboardReady(el)){stable=null;return false;}
    if(stable!==el){stable=el;return false;}
    return true;
   },'Review Project combobox did not become stable and enabled');
   const el=picker();
   check(el===stable&&keyboardReady(el)&&ready(),'Review Project changed before trusted click');
   record('before-trusted-open',{element:describe(el)});
   await trustedClick(el);
   record('after-trusted-open',{element:describe(picker()),sameElement:picker()===el});
  }else{
   const el=picker();
   el.focus();
   el.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,button:0}));
  }
  await until(()=>menu(),'Owned listbox did not open');
  await until(()=>option(),'Exact enabled option absent');
  if(reviewProject){
   record('before-trusted-option',{label:normalized(option().textContent),listbox:menu().id});
   await trustedClick(option());
  }else option().click();
  await until(()=>normalized(picker()?.textContent)===value&&picker()?.getAttribute('aria-expanded')!=='true',
    'Selected option not reflected by real combobox');
  if(reviewProject){
   assertReviewIdentity();
   console.info('HR02_REVIEW_SELECTOR_LIFECYCLE '+JSON.stringify({actor,panel:title,interaction,reviewObservers:choiceQueries('hr02-review-projects').map(q=>q.getObserversCount())}));
  }
  await pause(70);
 }catch(e){throw Error(String(e)+' '+diagnostic());}
 finally{observer.disconnect();unsubscribe();eventTypes.forEach(type=>document.removeEventListener(type,onEvent,true));}
}
const button=(title,label)=>[...(panel(title)?.querySelectorAll('button')??[])].find(n=>n.textContent?.trim()===label);
async function click(title,label){
 await until(()=>button(title,label)&&!button(title,label).disabled,'Missing enabled '+title+' button '+label);
 button(title,label).click();await pause(70);
}
async function input(title,label,value){
 const field=()=>[...(panel(title)?.querySelectorAll('label')??[])].find(n=>n.textContent.trim()===label);
 await until(()=>field(),'Missing '+title+' field '+label);
 const el=document.getElementById(field().htmlFor);
 check(el&&!el.disabled,'Missing or disabled input '+label);
 const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
 Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);
 el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));await pause(70);
}
async function openSite(){
 await choose(siteTitle,'Project','SEND — Sending site',['hr02-site-projects',project]);
 await input(siteTitle,'Period start (1st or 16th)',period);
 await click(siteTitle,'Open period');
}
async function openReview(){
 await choose(reviewTitle,'Project','SEND — Sending site',['hr02-review-projects',project]);
 await input(reviewTitle,'Period start (1st or 16th)',period);
 await click(reviewTitle,'Open');
}
async function addSite(end){
 await input(siteTitle,'Work date',workDate);
 await choose(siteTitle,'Employee','SITE-SYN — Synthetic worker',['hr02-site-roster',worker]);
 await input(siteTitle,'End (minutes)',String(end));
 await input(siteTitle,'Work type','Synthetic site work');
 await click(siteTitle,'Add line');
}
async function run(){
 mount('site');await openSite();await addSite(720);
 check(button(siteTitle,'Save draft snapshot')&&!button(siteTitle,'Save draft snapshot').disabled,'Draft not savable');
 await click(siteTitle,'Save draft snapshot');
 await until(()=>panel(siteTitle)?.textContent.includes('Version 1 · DRAFT'),'Draft version not read back');
 await click(siteTitle,'Submit period');
 await until(()=>panel(siteTitle)?.textContent.includes('Version 2 · SUBMITTED'),'Submission not read back');
 check(!button(siteTitle,'Save draft snapshot'),'Submitted editor still accessible');
 check(!text().includes('PRIVATE_SENTINEL_NOT_VISIBLE'),'Private field leaked');

 mount('hr');await openReview();
 await until(()=>panel(reviewTitle)?.textContent.includes('Version 2 · State: SUBMITTED'),'HR review missing submitted revision');
 await input(reviewTitle,'Return reason','Synthetic return');
 await click(reviewTitle,'Return to site for correction');
 await until(()=>panel(reviewTitle)?.textContent.includes('Attendance unavailable or access changed.'),'Malformed return receipt not rejected');
 check(history.length===2,'Malformed receipt changed fixture history');
 await click(reviewTitle,'Return to site for correction');
 await until(()=>panel(reviewTitle)?.textContent.includes('Attendance unavailable or access changed.'),'Wrong identity receipt not rejected');
 check(history.length===2&&!panel(reviewTitle)?.textContent.includes('Return recorded.'),'Wrong identity confirmed return');
 await click(reviewTitle,'Return to site for correction');
 await until(()=>panel(reviewTitle)?.textContent.includes('Version 3 · State: RETURNED'),'Return readback absent');
 same(returnAttempts,[returnAttempts[0],returnAttempts[0],returnAttempts[0]],'Retry did not preserve exact return request ID');

 mount('site');await openSite();
 await until(()=>panel(siteTitle)?.textContent.includes('Synthetic return'),'Return reason not visible to site');
 await click(siteTitle,'Remove line');await addSite(730);
 await input(siteTitle,'Reason for edit','Synthetic site correction');
 await click(siteTitle,'Save draft snapshot');
 await until(()=>panel(siteTitle)?.textContent.includes('Version 4 · RETURNED'),'Corrected returned draft missing');
 await click(siteTitle,'Resubmit period');
 await until(()=>panel(siteTitle)?.textContent.includes('Version 5 · SUBMITTED'),'Resubmission absent');

 mount('hr');await openReview();
 await click(reviewTitle,'Direct HR correction');
 await input(reviewTitle,'End (minutes)','740');
 await input(reviewTitle,'Correction reason','Synthetic reviewed correction');
 await until(()=>panel(reviewTitle)?.textContent.includes('Raw minutes before → after: 250 → 260')&&panel(reviewTitle)?.textContent.includes('Added: 1 · Removed: 1 · Unchanged: 0'),'Correction impact absent');
 await click(reviewTitle,'Confirm corrected snapshot');
 await until(()=>panel(reviewTitle)?.textContent.includes('Version 6 · State: SUBMITTED'),'HR correction absent');
 await click(reviewTitle,'Version 2');
 await until(()=>panel(reviewTitle)?.textContent.includes('12:00'),'Historical interval not preserved');
 await until(()=>panel(reviewTitle)?.textContent.includes('Selected revision to current revision')&&panel(reviewTitle)?.textContent.includes('Raw minutes before → after: 240 → 260'),'Historical comparison absent');
 check(!button(reviewTitle,'Direct HR correction'),'Historical revision editable');
 await click(reviewTitle,'Current version');
 await until(()=>panel(reviewTitle)?.textContent.includes('12:20'),'Corrected current interval not visible');
 same(history.map(x=>x.action),['CREATE','SUBMIT','RETURN','EDIT','RESUBMIT','HR_CORRECT'],'Wrong attendance lifecycle');
 check(history[1].lines[0].endMinute===720&&history[4].lines[0].endMinute===730&&history[5].lines[0].endMinute===740,'Historical fixture snapshots overwritten');

 await choose(allocationTitle,'Sending Project','SEND — Sending site',['hr02-allocation-projects',project]);
 await choose(allocationTitle,'Receiving Company','SYN-B — Synthetic B');
 await choose(allocationTitle,'Receiving Project','SMALL — Small job',['hr02-allocation-projects',target]);
 await input(allocationTitle,'Valid from',period);await input(allocationTitle,'Valid through',workDate);
 await input(allocationTitle,'Authorization reference','Synthetic authorization');
 await click(allocationTitle,'Create allocation');
 await until(()=>allocation&&!allocation.revokedAt&&panel(allocationTitle)?.textContent.includes('Allocation recorded.'),'Allocation creation missing');
 await choose(allocationTitle,'Select allocation',period+' — '+workDate+' (Not revoked) · '+allocationId.slice(0,8),['hr02-allocations',allocationId]);
 await input(allocationTitle,'Authorization reference','Synthetic revocation');
 await click(allocationTitle,'Revoke selected allocation');
 await until(()=>allocation?.revokedAt&&panel(allocationTitle)?.textContent.includes('Allocation recorded.'),'Revocation missing');
 check(allocation.id===allocationId&&allocation.targetProjectId===target,'Revocation rewrote allocation');

 await input(officeTitle,'Period start (1st or 16th)',period);
 await click(officeTitle,'Open period');
 await choose(officeTitle,'File format','Explicit column mapping');
 const file=panel(officeTitle).querySelector('input[type=file]');check(file,'Missing office file input');
 const transfer=new DataTransfer();transfer.items.add(new File(['Worker,Date,In,Out,Work\nSITELESS,2026-11-20,08:00,12:30,Office import\n'],'clock.csv',{type:'text/csv'}));
 file.files=transfer.files;file.dispatchEvent(new Event('change',{bubbles:true}));await pause(70);
 await input(officeTitle,'Employee code column','Worker');
 await input(officeTitle,'Date column','Date');
 await input(officeTitle,'Start column','In');
 await input(officeTitle,'End column','In');
 await input(officeTitle,'Work type column','Work');
 check(button(officeTitle,'Preview file').disabled,'Duplicate mapping allowed');
 await input(officeTitle,'End column','Out');
 await click(officeTitle,'Preview file');
 await until(()=>panel(officeTitle)?.textContent.includes('Preview — not saved'),'Office preview absent');
 check(previewCalls===1&&officeSaves===0&&!officeSnapshot,'Preview mutated office ledger');
 check(button(officeTitle,'Confirm and save entire period').disabled,'Office save allowed without reason');
 await input(officeTitle,'Reason for recording or correction','Synthetic office import');
 await click(officeTitle,'Confirm and save entire period');
 await until(()=>panel(officeTitle)?.textContent.includes('SITELESS')&&panel(officeTitle)?.textContent.includes('Version 1'),'Office saved readback absent');
 check(officeSaves===1&&officeSnapshot.lines[0].endMinute===750,'Wrong saved office interval');

 mount('site-read');await openSite();
 await until(()=>panel(siteTitle)?.textContent.includes('Version 6 · SUBMITTED'),'Read-only site actor cannot read submitted snapshot');
 check(!button(siteTitle,'Add line')&&!button(siteTitle,'Save draft snapshot')&&!panel(reviewTitle)&&!panel(officeTitle)&&!panel(allocationTitle),'Read-only actor sees write/HR controls');
 check(!transportError,'Unexpected transport call');
 document.body.dataset.result='PASS';
}
run().catch(e=>{document.body.dataset.result='FAIL';document.body.dataset.error=String(e);});
