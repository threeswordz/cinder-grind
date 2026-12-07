// Real office editor and API client; synthetic server-shaped transport only.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider,onlineManager} from '@tanstack/react-query';
import {HrOfficeAttendancePanel} from '/src/hr/HrOfficeAttendancePanel.tsx';
import {setCsrfToken} from '/src/api/client.ts';

const id=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const company=id('1'),other=id('2'),worker=id('3'),batch=id('4'),foreignBatch=id('5'),actorId=id('a');
const period='2026-12-01',day='2026-12-04',privateMarker='OFFICE_PRIVATE_SENTINEL';
const route=c=>'/hr/companies/'+c+'/office-attendance/'+period;
const check=(v,m)=>{if(!v)throw Error(m);};
const same=(a,b,m)=>check(JSON.stringify(a)===JSON.stringify(b),m);
const reply=(data,status=200)=>new Response(JSON.stringify(status<400?{data}:{code:'SYNTHETIC_DENIAL',detail:'Synthetic denial'}),{status,headers:{'content-type':'application/json'}});
const line={employeeId:worker,workDate:day,startMinute:480,endMinute:720,workType:'Existing office work'};
const lineView=l=>({...l,employee:{employeeCode:'OFFICE-A',employeeName:'Synthetic employee',privateMarker},privateMarker});
const history=[{id:batch,projectId:null,periodStart:period,version:1,state:'SUBMITTED',action:'OFFICE_SAVE',lines:[lineView(line)]}];
let active=company,readMode='normal',previewMode='normal',saveMode='normal',transportError='',previews=[],writes=[],committedRequest;
window.fetch=async(url,options={})=>{
 try{
  const p=new URL(String(url),location.href).pathname.replace('/api/v1',''),method=options.method??'GET';
  check(options.credentials==='include','Missing credential option');
  if(p==='/auth/csrf')return reply({csrfToken:'synthetic-csrf'});
  if(p===route(active)&&method==='GET'){
   if(readMode==='deny')return reply(null,403);
   if(active===other)return reply(null);
   const current=history.at(-1);
   if(readMode==='wrong-lines')return reply({...current,version:current.version+1,lines:[lineView({...line,endMinute:749,workType:'Correction'})]});
   return reply(readMode==='wrong-period'?{...current,periodStart:'2026-12-16'}:current);
  }
  check(active===company&&method==='POST','Unexpected synthetic transport scope '+p);
  check(new Headers(options.headers).get('X-CSRF-Token')==='synthetic-csrf','Missing CSRF token');
  const body=JSON.parse(String(options.body));
  if(p===route(company)+'/preview'){
   previews.push(structuredClone(body));
   check(body.expectedVersion===history.at(-1).version&&body.csv.includes('OFFICE-A,2026-12-04,08:00,12:30,Correction'),'Wrong CSV or version');
   return reply({expectedVersion:body.expectedVersion+(previewMode==='wrong-version'?1:0),lines:[{...line,endMinute:750,workType:'Correction'}]},201);
  }
  if(p===route(company)){
   writes.push(structuredClone(body));
   check(typeof body.requestId==='string'&&body.requestId.length===36,'Missing request identity');
   same(Object.keys(body.lines[0]).sort(),['employeeId','endMinute','startMinute','workDate','workType'].sort(),'Private or unexpected line fields');
   if(committedRequest?.requestId===body.requestId){
    same(body,committedRequest,'Committed replay changed the request');
    return reply({id:batch,version:body.expectedVersion+1},201);
   }
   check(body.expectedVersion===history.at(-1).version&&body.reason==='Synthetic correction'&&body.lines.length===1&&body.lines[0].endMinute===750,'Wrong save body');
   if(saveMode==='deny')return reply(null,403);
   if(saveMode==='wrong-id')return reply({id:foreignBatch,version:body.expectedVersion+1},201);
   if(saveMode==='wrong-version')return reply({id:batch,version:body.expectedVersion+2},201);
   if(saveMode==='no-readback')return reply({id:batch,version:body.expectedVersion+1},201);
   if(saveMode==='wrong-lines'){readMode='wrong-lines';return reply({id:batch,version:body.expectedVersion+1},201);}
   const next={...history.at(-1),version:body.expectedVersion+1,lines:body.lines.map(lineView)};
   history.push(next);committedRequest=structuredClone(body);
   if(saveMode==='lost-response')return reply(null,503);
   return reply({id:batch,version:next.version},201);
  }
  throw Error('Unexpected synthetic transport '+p);
 }catch(e){transportError=String(e);return reply(null,500);}
};
const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
const root=createRoot(document.getElementById('root'));
function mount(c){
 active=c;
 const user={id:actorId,companyId:company,email:'synthetic@example.invalid',displayName:'Synthetic HR',roleCodes:[],permissions:['hr.attendance.office.manage']};
 root.render(<QueryClientProvider client={client}><HrOfficeAttendancePanel user={user} companyId={c} language="en"/></QueryClientProvider>);
}
setCsrfToken(null);
const pause=(ms=40)=>new Promise(resolve=>setTimeout(resolve,ms));
const text=()=>document.getElementById('root').textContent??'';
async function until(fn,msg){for(let i=0;i<250;i++){if(transportError)throw Error(transportError);if(fn())return;await pause();}throw Error(msg+'; DOM '+text().slice(0,500));}
const seen=s=>until(()=>text().includes(s),'Missing '+s);
const norm=s=>(s??'').replace(/\s+/g,' ').trim();
const button=label=>[...document.querySelectorAll('#root button')].find(n=>norm(n.textContent)===label);
const enabled=label=>!!button(label)&&!button(label).disabled;
let serial=0;
async function click(label){
 await until(()=>enabled(label),'Missing enabled '+label);
 const el=button(label),id=++serial;window.__hr06R16Input={id,node:el,stage:label,target:label,done:false,error:null};
 await until(()=>window.__hr06R16Input?.id===id&&window.__hr06R16Input.done,'Trusted input timeout '+label);
 const error=window.__hr06R16Input.error;delete window.__hr06R16Input;check(!error,'Trusted input failed '+label+': '+error);
 await pause(80);
}
async function field(label,value){
 const find=()=>[...document.querySelectorAll('#root label')].find(n=>norm(n.textContent)===label);
 await until(()=>find(),'Missing field '+label);
 const el=document.getElementById(find().htmlFor);check(el&&!el.disabled,'Disabled field '+label);
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);
 el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));await pause(80);
}
async function open(){await field('Period start (1st or 16th)',period);await click('Open period');}
const failed='Unable to access or process attendance. Check the file, permissions and current version.';
const save='Confirm and save entire period',preview='Preview — not saved',success='Saved. Refresh to read the recorded version.';
const stage=s=>console.info('HR06_R16_OFFICE_JOURNEY '+s);
async function run(){
 readMode='wrong-period';mount(company);await open();await seen(failed);
 check(!text().includes('OFFICE-A')&&!button('Preview file'),'Wrong period exposed source');
 readMode='normal';await click('Refresh');await seen('Version 1');await seen('OFFICE-A');
 check(!text().includes(privateMarker),'Private field rendered');
 const file=document.querySelector('#root input[type=file]');check(file,'Missing CSV input');
 const transfer=new DataTransfer();transfer.items.add(new File(['employeeCode,workDate,startTime,endTime,workType\nOFFICE-A,2026-12-04,08:00,12:30,Correction\n'],'office-r16.csv',{type:'text/csv'}));
 file.files=transfer.files;file.dispatchEvent(new Event('change',{bubbles:true}));await pause(80);
 previewMode='wrong-version';await click('Preview file');await seen(failed);
 check(!text().includes(preview)&&!button(save)&&writes.length===0,'Wrong-version preview admitted');
 previewMode='normal';await click('Preview file');await seen(preview);
 await seen('Changes to recorded attendance intervals');await seen('Added: 1 · Removed: 1 · Unchanged: 0');
 const detailCells=kind=>[...document.querySelectorAll('#root table[aria-label="'+kind+'"] tbody tr')].map(row=>[...row.querySelectorAll('td')].map(cell=>norm(cell.textContent)));
 same(detailCells('Removed'),[['OFFICE-A — Synthetic employee',day,'08:00','12:00','Existing office work']],'Removed interval details differ from recorded source');
 same(detailCells('Added'),[['OFFICE-A — Synthetic employee',day,'08:00','12:30','Correction']],'Added interval details differ from preview source');
 check(!text().includes(privateMarker),'Private field rendered in preview comparison');
 check(!enabled(save),'Reasonless save admitted');
 await field('Reason for recording or correction','Synthetic correction');
 stage('WRONG_PERIOD_AND_PREVIEW_VERSION_DENIAL');
 let original;
 for(const mode of ['wrong-id','wrong-version','deny','no-readback']){
  saveMode=mode;const count=writes.length;
  await click(save);await until(()=>writes.length===count+1&&enabled(save)&&text().includes(failed),'Save failure not recovered '+mode);
  check(history.length===1&&text().includes(preview)&&!text().includes(success),'False success or lost draft '+mode);
  if(!original)original=structuredClone(writes.at(-1));else same(writes.at(-1),original,'Exact retry body changed '+mode);
 }
 // Exact receipt identity with mismatched source must not clear the draft or report success.
 saveMode='wrong-lines';await click(save);await seen('Version 2');await seen('The period changed. Preview the file again.');
 await seen(failed);
 check(history.length===1&&text().includes(preview)&&!text().includes(success)&&!enabled(save)&&!button('Verify previous save'),'Mismatched recorded lines accepted');
 check(!text().includes('Changes to recorded attendance intervals')&&detailCells('Removed').length===0&&detailCells('Added').length===0,'Stale source comparison visible');
 same(writes.at(-1),original,'Mismatch changed retry body');
 readMode='normal';await click('Refresh');await seen('Version 1');await until(()=>enabled(save),'Recovered exact preview not available');
 saveMode='lost-response';await click(save);
 await until(()=>history.length===2&&enabled('Refresh')&&text().includes(failed),'Committed response loss not observed');
 check(!text().includes(success),'Lost response reported success without a receipt');
 await click('Refresh');await seen('Version 2');
 check(!enabled(save)&&!text().includes(success),'Refreshed revision alone bypassed receipt verification');
 await click('Verify previous save');await seen(success);
 same(writes.at(-1),original,'Exact retry changed on success');
 check(history.length===2&&history[0].lines[0].endMinute===720&&history[1].lines[0].endMinute===750,'Incorrect immutable history');
 check(!text().includes(preview)&&!button(save)&&!text().includes(privateMarker),'Saved or private state incorrect');
 check(!text().includes('Changes to recorded attendance intervals'),'Saved preview comparison persisted');
 stage('EXACT_RECEIPT_READBACK_AND_RETRY');
 stage('LOST_COMMITTED_RESPONSE_VERIFIED_WITHOUT_SECOND_REVISION');
 readMode='deny';await click('Refresh');await seen(failed);check(!text().includes('OFFICE-A'),'Denied read still exposed attendance');
 readMode='normal';await click('Refresh');await seen('Version 2');await seen('OFFICE-A');
 const writesBeforePause=writes.length;
 try{
  onlineManager.setOnline(false);await click('Refresh');await seen(failed);
  check(!text().includes('OFFICE-A')&&!button('Preview file')&&!button(save)&&writes.length===writesBeforePause,'Paused read exposed retained source or action');
 }finally{onlineManager.setOnline(true);}
 await seen('Version 2');await seen('OFFICE-A');
 stage('PAUSED_CURRENT_READ_DENIAL');
 mount(other);await until(()=>!text().includes('OFFICE-A')&&!enabled('Open period'),'Old Company scope persisted');
 await open();await seen('Version 0');check(!text().includes('OFFICE-A')&&!button(save)&&history.length===2,'Foreign Company source leaked or mutated');
 stage('READ_DENIAL_AND_COMPANY_REMOUNT');
 document.body.dataset.result='PASS';
}
run().catch(e=>{document.body.dataset.result='FAIL';document.body.dataset.error=String(e);});
