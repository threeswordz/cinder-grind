// Actual React/MUI source editor with synthetic server-shaped transport only.
// No actual session, database, retained data, grants or human UAT.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {HrSiteAttendancePanel} from '/src/hr/HrSiteAttendancePanel.tsx';
import {setCsrfToken} from '/src/api/client.ts';

const id=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const company=id('1'),other=id('2'),project=id('3'),otherProject=id('4'),worker=id('5'),batch=id('7');
const period='2026-12-01',day='2026-12-04',privateMarker='SYNTHETIC_PRIVATE_MARKER_NOT_VISIBLE';
const route=p=>'/hr/projects/'+p+'/attendance/'+period;
const projectView={id:project,projectCode:'SITE-A',projectName:'Synthetic A',privateMarker};
const otherView={id:otherProject,projectCode:'SITE-B',projectName:'Synthetic B'};
const workerView={id:worker,employeeCode:'WORK-A',employeeName:'Synthetic worker A',privateMarker};
const check=(v,m)=>{if(!v)throw Error(m);};
const same=(a,b,m)=>check(JSON.stringify(a)===JSON.stringify(b),m);
const page=items=>({items,nextAfter:null});
const reply=(data,status=200)=>new Response(JSON.stringify(status<400?{data}:{code:'SYNTHETIC_DENIAL',detail:'Synthetic denial'}),{status,headers:{'content-type':'application/json'}});
const snapshotHistory=[],attempts=[];
const current=()=>snapshotHistory.at(-1)??null;
let actor={id:id('a'),companyId:company,manage:true},transportError='',postMode='normal';
let sourceMode={projects:'normal',roster:'normal',allocations:'normal'},held=null;
const source=async(kind,data)=>{
 if(sourceMode[kind]==='deny')return reply(null,403);
 if(sourceMode[kind]==='pending'){
  check(!held,'Unexpected duplicate pending transport');
  await new Promise(resolve=>{held={kind,resolve};});
 }
 return reply(data);
};
const append=(state,action,reason,lines)=>{
 const snap={id:batch,projectId:project,periodStart:period,version:snapshotHistory.length+1,state,action,reason:reason??null,lines:structuredClone(lines)};
 snapshotHistory.push(snap);return snap;
};
const lineView=l=>({...l,employee:{employeeCode:workerView.employeeCode,employeeName:workerView.employeeName,privateMarker},privateMarker});
window.fetch=async(url,options={})=>{
 try{
  const p=new URL(String(url),location.href).pathname.replace('/api/v1',''),method=options.method??'GET';
  check(options.credentials==='include','Existing API client lost credential option');
  if(p==='/auth/csrf')return reply({csrfToken:'synthetic-csrf'});
  const selected=actor.companyId===company?project:otherProject;
  if(p==='/hr/attendance/site-projects'&&method==='GET')return source('projects',page([actor.companyId===company?projectView:otherView]));
  if(p===route(selected)&&method==='GET'){check(options.cache==='no-store','Site attendance read must be current');return reply(selected===project?current():null);}
  if(p===route(selected)+'/allocations'&&method==='GET'){
   check(actor.manage,'Read-only actor requested allocations');return source('allocations',[]);
  }
  if((p==='/hr/projects/'+selected+'/attendance-roster/'+period||p==='/hr/projects/'+selected+'/attendance-roster/'+day)&&method==='GET'){
   check(actor.manage,'Read-only actor requested roster');return source('roster',page(selected===project?[workerView]:[]));
  }
  if(p===route(project)&&method==='POST'){
   check(actor.companyId===company&&actor.manage,'Wrong mutation actor or scope');
   check(new Headers(options.headers).get('X-CSRF-Token')==='synthetic-csrf','Missing CSRF');
   const body=JSON.parse(String(options.body));attempts.push(structuredClone(body));
   check(body.expectedVersion===(current()?.version??0),'Wrong expected version');
   check(typeof body.requestId==='string'&&body.requestId.length===36,'Missing request identity');
   if(postMode==='deny')return reply(null,403);
   if(postMode==='wrong-id')return reply({id:otherProject,version:body.expectedVersion+1},201);
   if(postMode==='wrong-readback')return reply({id:batch,version:body.expectedVersion+1},201);
   if(body.action==='CREATE'||body.action==='EDIT'){
    check(body.action==='CREATE'?!current():current()?.state==='RETURNED','Wrong draft lifecycle');
    check(body.lines.length===1&&body.lines[0].employeeId===worker&&body.lines[0].workDate===day&&body.lines[0].allocationId===null,'Wrong source line');
    same(Object.keys(body.lines[0]).sort(),['allocationId','employeeId','endMinute','startMinute','workDate','workType'].sort(),'Display or private fields sent in mutation');
    check(body.action==='CREATE'||body.reason==='Synthetic correction','Missing correction reason');
    const next=append(body.action==='CREATE'?'DRAFT':'RETURNED',body.action,body.reason,body.lines.map(lineView));
    return reply({id:batch,version:next.version},201);
   }
   check((body.action==='SUBMIT'&&current()?.state==='DRAFT')||(body.action==='RESUBMIT'&&current()?.state==='RETURNED'),'Wrong submit lifecycle');
   check(!('lines' in body),'Submit unexpectedly changed lines');
   const next=append('SUBMITTED',body.action,null,current().lines);
   return reply({id:batch,version:next.version},201);
  }
  throw Error('Unexpected synthetic transport '+method+' '+p);
 }catch(e){transportError=String(e);return reply(null,500);}
};
const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
const root=createRoot(document.getElementById('root'));
function mount(next){
 actor=next;
 const user={id:actor.id,companyId:actor.companyId,email:'synthetic@example.invalid',displayName:'Synthetic actor',roleCodes:[],permissions:actor.manage?['hr.attendance.site.view','hr.attendance.site.manage']:['hr.attendance.site.view']};
 // Deliberately reuse both root and QueryClient. Only the application may remount its scope.
 root.render(<QueryClientProvider client={client}><HrSiteAttendancePanel user={user}/></QueryClientProvider>);
}
setCsrfToken(null);
const pause=(ms=40)=>new Promise(resolve=>setTimeout(resolve,ms));
const text=()=>document.getElementById('root').textContent??'';
async function until(fn,msg){for(let i=0;i<250;i++){if(transportError)throw Error(transportError);if(fn())return;await pause();}throw Error(msg+'; DOM '+text().slice(0,500));}
const seen=s=>until(()=>text().includes(s),'Missing '+s);
const norm=s=>(s??'').replace(/\s+/g,' ').trim();
const button=label=>[...document.querySelectorAll('#root button')].find(n=>norm(n.textContent)===label);
const enabled=label=>!!button(label)&&!button(label).disabled;
const picker=label=>[...document.querySelectorAll('#root [role=combobox]')].find(n=>(n.getAttribute('aria-labelledby')??'').split(' ').some(x=>norm(document.getElementById(x)?.textContent)===label));
const queryIdle=prefix=>client.getQueryCache().findAll({queryKey:[prefix]}).some(q=>q.getObserversCount()>0&&q.state.status==='success'&&q.state.fetchStatus==='idle');
let serial=0;
async function trusted(el,stage){
 check(el?.isConnected,'Missing trusted target '+stage);
 const id=++serial;window.__hr06R15Input={id,node:el,stage,target:stage,done:false,error:null};
 await until(()=>window.__hr06R15Input?.id===id&&window.__hr06R15Input.done,'Trusted input timeout '+stage);
 const error=window.__hr06R15Input.error;delete window.__hr06R15Input;check(!error,'Trusted input failed '+stage+': '+error);
}
async function click(label){await until(()=>enabled(label),'Missing enabled '+label);await trusted(button(label),label);await pause(80);}
async function choose(label,value,prefix){
 await until(()=>picker(label)&&picker(label).getAttribute('aria-disabled')!=='true'&&queryIdle(prefix),'Picker unavailable '+label);
 await trusted(picker(label),label);
 const option=()=>{const el=picker(label),list=el?.getAttribute('aria-expanded')==='true'&&document.getElementById(el.getAttribute('aria-controls'));return list&&[...list.querySelectorAll('[role=option]')].find(n=>norm(n.textContent)===value);};
 await until(()=>option(),'Missing owned option '+value);await trusted(option(),value);
 await until(()=>norm(picker(label)?.textContent)===value&&picker(label)?.getAttribute('aria-expanded')!=='true','Selection did not commit '+value);
 await pause(100);
}
async function field(label,value){
 const find=()=>[...document.querySelectorAll('#root label')].find(n=>norm(n.textContent)===label);
 await until(()=>find(),'Missing field '+label);
 const el=document.getElementById(find().htmlFor);check(el&&!el.disabled,'Disabled field '+label);
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);
 el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));await pause(80);
}
const ready=()=>until(()=>['hr02-site-period','hr02-site-roster','hr02-site-allocations','hr02-site-projects'].every(queryIdle),'Source queries not settled');
async function openSite(name='SITE-A — Synthetic A'){
 await choose('Project',name,'hr02-site-projects');await field('Period start (1st or 16th)',period);await click('Open period');
}
async function addLine(start,end,work='Synthetic attendance'){
 await field('Work date',day);await ready();
 await choose('Employee','WORK-A — Synthetic worker A','hr02-site-roster');
 await field('Start (minutes)',String(start));await field('End (minutes)',String(end));await field('Work type',work);await click('Add line');
}
async function pending(kind,prefix){
 const count=attempts.length;sourceMode[kind]='pending';
 const refetch=client.refetchQueries({queryKey:[prefix],type:'active'});
 try{
  await until(()=>held?.kind===kind,'No held '+kind+' request');
  await until(()=>!enabled('Save draft snapshot')&&!enabled('Add line'),'Pending '+kind+' did not gate mutation');
  check(attempts.length===count,'Unexpected mutation while pending '+kind);
 }finally{sourceMode[kind]='normal';const h=held;held=null;h?.resolve();}
 await refetch;await ready();await until(()=>enabled('Save draft snapshot'),'Save did not recover '+kind);
}
const failure='Attendance unavailable, denied or changed. Refresh before retrying.';
const stage=s=>console.info('HR06_R15_JOURNEY '+s);
async function run(){
 const maker={id:id('a'),companyId:company,manage:true};
 mount(maker);await openSite();await ready();await addLine(480,720);
 await seen('08:00');check(button('Remove line'),'Added row absent');
 await field('Start (minutes)','600');await field('End (minutes)','780');await click('Add line');await seen(failure);
 check(document.querySelectorAll('#root tbody tr').length===1&&attempts.length===0,'Overlap added or wrote a row');
 for(const [kind,prefix] of [['projects','hr02-site-projects'],['roster','hr02-site-roster'],['allocations','hr02-site-allocations']])await pending(kind,prefix);
 stage('OVERLAP_AND_PENDING_SCOPE_DENIAL');
 await click('Save draft snapshot');await seen('Version 1 · DRAFT');await ready();
 postMode='wrong-id';await click('Submit period');await seen(failure);
 check(current().version===1,'Wrong receipt mutated synthetic history');
 const first=structuredClone(attempts.at(-1));postMode='wrong-readback';await click('Submit period');await seen(failure);
 check(current().version===1,'Unconfirmed receipt advanced site history');same(attempts.at(-1),first,'Unconfirmed receipt changed retry body');
 postMode='deny';await click('Submit period');await seen(failure);
 check(current().version===1,'Denied submit mutated history');same(attempts.at(-1),first,'Denial changed exact retry body');
 postMode='normal';await click('Submit period');await seen('Version 2 · SUBMITTED');
 same(attempts.at(-1),first,'Success changed exact retry body');
 check(!button('Add line')&&!button('Save draft snapshot'),'Submitted editor still present');
 stage('WRONG_ID_403_AND_EXACT_RETRY');
 // External synthetic HR return is not a claim of actual HR/API execution.
 append('RETURNED','RETURN','Synthetic return',current().lines);await click('Refresh');await seen('Version 3 · RETURNED');await ready();
 await click('Remove line');await addLine(480,730);check(!enabled('Resubmit period'),'Unsaved correction could resubmit');
 await field('Reason for edit','Synthetic correction');await click('Save draft snapshot');await seen('Version 4 · RETURNED');await ready();
 await click('Resubmit period');await seen('Version 5 · SUBMITTED');
 same(snapshotHistory.map(s=>s.action),['CREATE','SUBMIT','RETURN','EDIT','RESUBMIT'],'Unexpected lifecycle');
 check(snapshotHistory[1].lines[0].endMinute===720&&current().lines[0].endMinute===730,'Historical source changed');
 check(!text().includes(privateMarker),'Private server field rendered');
 stage('RETURNED_EDIT_AND_RESUBMIT');
 mount({id:id('b'),companyId:company,manage:false});
 await until(()=>!text().includes('WORK-A')&&!enabled('Open period'),'Old actor scope not cleared');
 await openSite();await seen('Version 5 · SUBMITTED');
 check(!button('Add line')&&!button('Save draft snapshot')&&!text().includes(privateMarker),'Read-only actor sees editor/private field');
 mount(maker);await until(()=>!enabled('Open period'),'Old actor selection survived');await openSite();await seen('Version 5 · SUBMITTED');
 append('RETURNED','RETURN','Synthetic second return',current().lines);await click('Refresh');await seen('Version 6 · RETURNED');await ready();
 await click('Remove line');await addLine(480,740,'Unsaved scope sentinel');await seen('Unsaved scope sentinel');
 for(const [kind,prefix] of [['roster','hr02-site-roster'],['allocations','hr02-site-allocations']]){
  sourceMode[kind]='deny';await client.refetchQueries({queryKey:[prefix],type:'active'});await seen(failure);
  check(!button('Save draft snapshot')&&!text().includes('Unsaved scope sentinel')&&!text().includes('WORK-A'),'Denied source exposed draft '+kind);
  sourceMode[kind]='normal';await client.refetchQueries({queryKey:[prefix],type:'active'});await ready();await seen('Unsaved scope sentinel');
 }
 const writes=attempts.length;
 mount({...maker,companyId:other});await until(()=>!text().includes('Unsaved scope sentinel')&&!text().includes('WORK-A')&&!enabled('Open period'),'Old Company draft or selection persisted');
 await openSite('SITE-B — Synthetic B');await seen('Version 0');await ready();
 check(!text().includes('WORK-A')&&!text().includes(privateMarker)&&!enabled('Save draft snapshot')&&attempts.length===writes,'Cross-Company source leak or write');
 mount(maker);await until(()=>!enabled('Open period'),'Other Company selection persisted');await openSite();await seen('Version 6 · RETURNED');await ready();
 check(!text().includes('Unsaved scope sentinel')&&text().includes('12:10')&&attempts.length===writes,'Abandoned draft survived Company switch or mutated server');
 stage('ACTOR_COMPANY_REMOUNT_AND_SOURCE_403_PRIVACY');
 document.body.dataset.result='PASS';
}
run().catch(e=>{document.body.dataset.result='FAIL';document.body.dataset.error=String(e);});
