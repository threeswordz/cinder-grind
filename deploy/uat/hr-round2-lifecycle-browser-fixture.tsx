// Real React/MUI workspace and correction editor; all transport and data synthetic.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {HrWorkspace,HrDirectCorrection} from '/src/hr/HrWorkspace.tsx';
import {HrEmploymentEvidence} from '/src/hr/HrEmploymentEvidence.tsx';
import {HrDocumentsPanel} from '/src/hr/HrDocumentsPanel.tsx';
import {setCsrfToken} from '/src/api/client.ts';

const id=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const company=id('1'),employee=id('2'),actorA=id('3'),actorB=id('4'),project=id('5'),batch=id('6'),employment=id('7');
const employeeRow={id:employee,employeeCode:'SYN-E01',employeeName:'Synthetic Employee',jobTitle:null,isActive:true};
const route='/hr/companies/'+company+'/employees/'+employee+'/employment';
const attendanceRoute='/hr/companies/'+company+'/projects/'+project+'/attendance/2026-12-01';
const permissions=['hr.employment.view','hr.employment.manage'];
const revision=version=>({id:version.toString(16).padStart(8,'0')+'-0000-4000-8000-000000000001',version,payBasis:'MONTHLY',employmentForm:'PERMANENT',siteKind:'OFFICE',startDate:'2026-12-01',endDate:null,projectId:null,createdAt:'2026-12-01T00:00:00Z'});
let revisions=[revision(1)],actor=actorA,mode='success',canManage=true,attempts=[],attendanceAttempts=[],transportError='',committed=new Map(),held=null;
let badDocumentPage=true,documentReads=0;
let correctionSaved=0,revealMode='success',revealCalls=0,revealHeld=null,revealRefresh=0;
let correctionReadback=null,correctionReadbackWrong=true;
const check=(value,message)=>{if(!value)throw Error(message);};
const reply=(data,status=200)=>new Response(JSON.stringify(status<400?{data}:{code:'SYN_DENIED',detail:'Synthetic result'}),{status,headers:{'content-type':'application/json','cache-control':'private, no-store'}});
window.fetch=async(url,options={})=>{
 try{
  const p=new URL(String(url),location.href).pathname.replace(/^\/api\/v1/,'');
  const method=(options.method??'GET').toUpperCase();
  check(options.credentials==='include','Missing session credentials');
  if(p==='/auth/csrf'&&method==='GET')return reply({csrfToken:'synthetic-csrf'});
  if(p==='/hr/companies'&&method==='GET')return reply([{id:company,companyCode:'SYN',companyName:'Synthetic Company',categories:['employment'],permissions:canManage?permissions:['hr.employment.view']}]);
  if(p==='/hr/companies/'+company+'/employees'&&method==='GET')return reply({items:[employeeRow],nextCursor:null});
  if(p===route&&method==='GET')return reply({employee:employeeRow,employment:{id:employment,currentVersion:revisions.length,revisions}});
  if(p===route&&method==='POST'){
   check(new Headers(options.headers).get('X-CSRF-Token')==='synthetic-csrf','Missing CSRF');
   const raw=options.body,body=JSON.parse(raw);
   check(Object.keys(body).sort().join(',')==='expectedVersion,facts,requestId','Unexpected revision fields');
   check(Object.keys(body.facts).sort().join(',')==='employmentForm,endDate,hiringApprovalReference,payBasis,projectId,reason,siteKind,startDate','Unexpected facts');
   check(body.requestId.length===36&&body.facts.reason&&body.facts.hiringApprovalReference,'Missing revision evidence');
   const sender=actor;attempts.push({actor:sender,raw,body});
   if(mode==='denied'){canManage=false;return reply(null,403);}
   if(mode==='held')return new Promise(resolve=>{held=()=>resolve(reply({id:employee,version:body.expectedVersion+1},201));});
   const key=sender+':'+body.requestId,prior=committed.get(key);
   if(prior){check(prior.raw===raw,'Replay mutated exact serialized body');return reply(prior.receipt,201);}
   if(body.expectedVersion!==revisions.length)return reply(null,409);
   const receipt={id:employee,version:revisions.length+1};
   revisions=[...revisions,revision(receipt.version)];committed.set(key,{raw,receipt});
   if(mode==='lost')return reply(null,503);
   return reply(receipt,201);
  }
  if(p==='/hr/companies/'+company+'/employees/'+employee+'/documents'&&method==='GET'){
   documentReads++;
   const item={id:id('8'),version:1,createdAt:'2026-12-01T00:00:00Z'};
   return reply({items:badDocumentPage?[item,{...item,version:2}]:[item],nextCursor:null});
  }
  if(p===route+'/'+revision(1).id+'/reveal'&&method==='POST'){
   check(new Headers(options.headers).get('X-CSRF-Token')==='synthetic-csrf'&&options.body==='{}'&&options.cache==='no-store'&&options.redirect==='error','Unsafe private reveal transport');
   revealCalls++;
   if(revealMode==='denied')return reply(null,403);
   if(revealMode==='held')return new Promise(resolve=>{revealHeld=()=>resolve(reply({reason:'SYN-LATE-SECRET',hiringApprovalReference:'SYN-LATE-REF'}));});
   return reply({reason:'SYN-PRIVATE-REASON',hiringApprovalReference:'SYN-PRIVATE-REF'});
  }
  if(p===attendanceRoute&&method==='GET'){
   check(options.cache==='no-store','Correction readback must be current');
   check(!!correctionReadback,'Missing canonical correction');
   if(correctionReadbackWrong){correctionReadbackWrong=false;return reply({...correctionReadback,lines:correctionReadback.lines.map((l,i)=>i===0?{...l,endMinute:119}:l)});}
   return reply(correctionReadback);
  }
  if(p===attendanceRoute&&method==='POST'){
   check(new Headers(options.headers).get('X-CSRF-Token')==='synthetic-csrf','Missing correction CSRF');
   const body=JSON.parse(options.body);attendanceAttempts.push(body);
   check(body.action==='HR_CORRECT'&&body.expectedVersion===1&&body.reason==='Synthetic correction'&&body.lines.length===2,'Unexpected correction body');
   check(body.lines[0].startMinute===60&&body.lines[0].endMinute===120&&body.lines[1].startMinute===120&&body.lines[1].endMinute===180,'Expected touching intervals');
   correctionReadback={id:batch,projectId:project,periodStart:'2026-12-01',version:2,state:'SUBMITTED',action:'HR_CORRECT',reason:body.reason,createdAt:'2026-12-01T00:00:00Z',lines:body.lines.map(l=>({...l,allocation:null,employee:{employeeCode:'SYN-E01',employeeName:'Synthetic Employee'}}))};
   return reply({id:batch,version:2},201);
  }
  if(/^\/hr\/companies\/[^/]+\/deadlines$/.test(p)&&method==='GET')return reply({today:'2026-01-01',canManage:true,due:[],later:[],missingEnd:[],people:[],closed:[]});
  throw Error('Unexpected synthetic route '+method+' '+p);
 }catch(error){transportError=String(error);return reply(null,500);}
};
const root=createRoot(document.getElementById('root'));
const client=new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});
const draw=()=>root.render(<QueryClientProvider client={client}><HrWorkspace user={{id:actor,companyId:company,email:'synthetic@example.invalid',displayName:'Synthetic',roleCodes:['SYN'],permissions}}/></QueryClientProvider>);
setCsrfToken(null);
const text=()=>document.getElementById('root').textContent??'';
const buttons=label=>[...document.querySelectorAll('#root button')].filter(n=>n.textContent.trim()===label);
const button=label=>buttons(label).find(n=>!n.disabled);
const field=(label,scope=document.getElementById('root'))=>[...scope.querySelectorAll('input')].find(n=>n.labels&&[...n.labels].some(l=>l.textContent.replace(/\s*\*\s*$/,'').trim()===label)&&n.getClientRects().length);
const editor=()=>[...document.querySelectorAll('#root .MuiPaper-root')].find(n=>n.querySelector('h6')?.textContent==='Record employment revision'&&n.querySelector('h6')?.closest('.MuiPaper-root')===n);
const idle=()=>client.getQueryCache().getAll().every(q=>q.state.fetchStatus==='idle');
const pause=()=>new Promise(resolve=>setTimeout(resolve,40));
async function until(fn,message){for(let i=0;i<250;i++){if(transportError)throw Error(transportError);const value=fn();if(value)return value;await pause();}throw Error(message+'; UI: '+text().slice(-700));}
let serial=0, stage='EMPLOYMENT_SUCCESS';
async function input(node,value){
 check(node?.isConnected,'Missing trusted input target at '+stage);
 const target=node.tagName+' '+(node.getAttribute('aria-label')??[...node.labels??[]].map(l=>l.textContent).join(' '))+' '+(node.textContent??'').trim().slice(0,80);
 const request={id:++serial,node,value,stage,target,done:false,error:null,trusted:false};
 const listener=event=>{if(event.isTrusted)request.trusted=true;};
 if(typeof value==='string')node.addEventListener('input',listener);
 window.__hrR2Input=request;
 try{await until(()=>request.done,'Trusted input timeout');check(!request.error,String(request.error));}
 finally{node.removeEventListener('input',listener);delete window.__hrR2Input;}
}
async function click(label){await input(await until(()=>button(label),'Missing '+label));}
async function fill(label,value,scope){const el=await until(()=>{const n=field(label,scope());return n&&!n.disabled?n:null;},'Missing editable '+label);await input(el,value);}
async function selectEmployee(previousRow=null){
 const actorAtSelection=actor;
 const row=await until(()=>{
  if(actor!==actorAtSelection||previousRow?.isConnected||!idle())return null;
  const companies=client.getQueryState(['hr1-a',actorAtSelection,company,'companies']);
  const employees=client.getQueryState(['hr1-a',actorAtSelection,company,company,'employees','']);
  if(companies?.status!=='success'||employees?.status!=='success')return null;
  return [...document.querySelectorAll('#root tr')].find(n=>n.isConnected&&n!==previousRow&&n.textContent.includes('SYN-E01'));
 },'Current actor employee row missing');
 await input(row);
 await until(()=>idle()&&client.getQueryState(['hr1-a',actorAtSelection,company,company,'employment',employee])?.status==='success'&&button('Edit employment facts'),'Current actor revision editor missing');
}
async function draft(reason){
 await click('Edit employment facts');
 await fill('Verified hiring approval reference','SYN-APPROVAL',editor);
 await fill('Revision reason',reason,editor);
 await until(()=>button('Record revision'),'Revision not ready');
}
async function refreshHistory(){await client.invalidateQueries({queryKey:['hr1-a',actor,company,company,'employment',employee]});await until(idle,'History refresh pending');}
function mark(name){console.log('HR_R2_JOURNEY '+name);}
async function main(){
 draw();await selectEmployee();await draft('Synthetic success');await click('Record revision');
 await until(()=>idle()&&text().includes('Employment revision recorded.')&&button('Edit employment facts'),'Success not confirmed');
 check(attempts.length===1&&attempts[0].body.expectedVersion===1&&revisions.length===2,'Wrong success transition');mark('EMPLOYMENT_SUCCESS');
 stage='EMPLOYMENT_STALE';
 await draft('Synthetic stale');revisions=[...revisions,revision(3)];await refreshHistory();
 await until(()=>text().includes('Employment history changed.')&&buttons('Record revision').length===1&&buttons('Record revision')[0].disabled,'Stale draft not disabled');
 check(attempts.length===1,'Stale draft issued POST');await click('Discard draft');await until(()=>idle()&&button('Edit employment facts'),'Discard did not refresh');
 await draft('Synthetic stale server race');revisions=[...revisions,revision(4)];await click('Record revision');
 await until(()=>idle()&&text().includes('Revision rejected.')&&button('Edit employment facts'),'Server conflict not handled');
 check(attempts.length===2&&attempts[1].body.expectedVersion===3&&revisions.length===4,'Conflict mutated history');mark('EMPLOYMENT_STALE');
 stage='EMPLOYMENT_EXACT_REPLAY';
 mode='lost';await draft('Synthetic lost receipt');await click('Record revision');
 await until(()=>button('Retry exact revision')&&text().includes('Outcome uncertain.'),'Lost receipt not replayable');
 await refreshHistory();check(revisions.length===5,'Lost receipt did not commit synthetic revision');
 check(field('Revision reason',editor()).disabled,'Uncertain body remains editable');
 mode='success';await click('Retry exact revision');
 await until(()=>idle()&&text().includes('Employment revision recorded.')&&button('Edit employment facts'),'Replay not accepted');
 check(attempts.length===4&&attempts[2].raw===attempts[3].raw&&revisions.length===5,'Replay duplicated or changed revision');mark('EMPLOYMENT_EXACT_REPLAY');
 stage='EMPLOYMENT_DENIAL';
 mode='denied';await draft('Synthetic denied');await click('Record revision');
 await until(()=>idle()&&!editor(),'Denied manage entitlement did not unmount editor');
 check(attempts.length===5&&revisions.length===5&&!text().includes('Synthetic denied'),'Denied request persisted draft or history');
 canManage=true;mode='success';await client.invalidateQueries({queryKey:['hr1-a',actor,company,'companies']});
 await until(()=>idle()&&button('Edit employment facts'),'Regrant not reflected');
 check(!field('Revision reason',editor())&&!button('Retry exact revision'),'Denied draft survived regrant');mark('EMPLOYMENT_DENIAL');
 stage='EMPLOYMENT_ACTOR_ISOLATION';
 mode='held';await draft('Synthetic actor A pending');await click('Record revision');await until(()=>held,'Pending request missing');
 const previousRow=await until(()=>[...document.querySelectorAll('#root tr')].find(n=>n.textContent.includes('SYN-E01')),'Old actor row missing');
 actor=actorB;draw();await selectEmployee(previousRow);check(!field('Revision reason',editor())&&!button('Retry exact revision'),'Actor B inherited draft');
 held();await pause();await until(()=>idle()&&button('Edit employment facts'),'Actor B not idle after old receipt');
 check(!text().includes('Employment revision recorded.')&&!text().includes('Synthetic actor A pending')&&attempts.length===6,'Old actor receipt contaminated current actor');
 mode='success';await draft('Synthetic actor B fresh');await click('Record revision');
 await until(()=>idle()&&text().includes('Employment revision recorded.'),'Actor B success missing');
 check(attempts.length===7&&attempts[6].actor===actorB&&attempts[6].body.requestId!==attempts[5].body.requestId,'Actor B reused actor A request');mark('EMPLOYMENT_ACTOR_ISOLATION');
 stage='ATTENDANCE_OVERLAP';
 const snapshot={id:batch,projectId:project,periodStart:'2026-12-01',version:1,state:'SUBMITTED',action:'SUBMIT',reason:null,createdAt:'2026-12-01T00:00:00Z',lines:[{employeeId:employee,allocationId:null,allocation:null,employee:{employeeCode:'SYN-E01',employeeName:'Synthetic Employee'},workDate:'2026-12-01',startMinute:60,endMinute:120,workType:'WORK'}]};
 root.render(<HrDirectCorrection snapshot={snapshot} route={attendanceRoute} language="en" revalidating={false} onCancel={()=>{throw Error('Unexpected cancel');}} onSaved={async()=>{correctionSaved++;}}/>);
 await click('Duplicate line for same employee');
 const endFields=()=>[...document.querySelectorAll('#root input')].filter(n=>[...n.labels??[]].some(l=>l.textContent.trim()==='End (minutes)'));
 const startFields=()=>[...document.querySelectorAll('#root input')].filter(n=>[...n.labels??[]].some(l=>l.textContent.trim()==='Start (minutes)'));
 await input(await until(()=>endFields()[1],'Duplicate missing'), '180');
 await input(await until(()=>startFields()[1],'Duplicate start missing'), '90');
 await fill('Correction reason','Synthetic correction',()=>document.getElementById('root'));
 await until(()=>text().includes('Check dates, time intervals')&&buttons('Confirm corrected snapshot')[0]?.disabled,'Partial overlap not blocked');
 check(attendanceAttempts.length===0,'Invalid overlapping correction was sent');
 await input(startFields()[1],'120');await click('Confirm corrected snapshot');
 await until(()=>text().includes('Correction rejected or response uncertain')&&attendanceAttempts.length===1,'Wrong same-version readback did not hold');
 check(correctionSaved===0,'Wrong readback confirmed correction');
 await click('Confirm corrected snapshot');
 await until(()=>correctionSaved===1&&attendanceAttempts.length===2,'Exact correction retry did not complete');
 check(JSON.stringify(attendanceAttempts[0])===JSON.stringify(attendanceAttempts[1]),'Correction retry changed request');mark('ATTENDANCE_OVERLAP');
 stage='EMPLOYMENT_EVIDENCE_REVEAL';
 const evidenceHistory={employee:employeeRow,employment:{id:employment,currentVersion:1,revisions:[revision(1)]}};
 const evidenceDraw=(revalidating=false)=>root.render(<HrEmploymentEvidence userId={actor} companyId={company} employeeId={employee} history={evidenceHistory} language="en" revalidating={revalidating} refreshAuthority={()=>{revealRefresh++;}}/>);
 async function chooseEvidence(){
   await input(await until(()=>document.querySelector('#root [role=combobox]'),'Missing evidence selector'));
   const option=await until(()=>[...document.querySelectorAll('[role=option]')].find(n=>n.textContent.includes('#1 —')),'Missing revision option');
   await input(option);
   await until(()=>button('Reveal protected evidence')&&!document.querySelector('[role=listbox]'),'Evidence menu did not settle');
 }
 evidenceDraw();await chooseEvidence();
 check(revealCalls===0&&!text().includes('SYN-PRIVATE-REASON'),'Private evidence loaded before explicit action');
 await click('Reveal protected evidence');
 await until(()=>text().includes('SYN-PRIVATE-REASON')&&text().includes('SYN-PRIVATE-REF'),'Authorized reason missing');
 await click('Hide protected evidence');
 await until(()=>!text().includes('SYN-PRIVATE-REASON')&&button('Reveal protected evidence'),'Hide failed');
 revealMode='held';await click('Reveal protected evidence');await until(()=>revealHeld,'Missing in-flight reveal');
 evidenceDraw(true);await until(()=>buttons('Reveal protected evidence')[0]?.disabled,'Revalidation did not block reveal');
 revealHeld();await pause();evidenceDraw(false);
 await until(()=>button('Reveal protected evidence'),'Revalidated reveal unavailable');
 check(!text().includes('SYN-LATE-SECRET'),'Late response survived revalidation');
 revealMode='denied';await click('Reveal protected evidence');
 await until(()=>revealRefresh===1&&text().includes('Protected evidence is unavailable'),'Denial failed to refresh authority');
 check(revealCalls===3&&!text().includes('SYN-PRIVATE-REASON')&&!text().includes('SYN-LATE-SECRET'),'Denial exposed evidence');
 actor=actorA;evidenceDraw();
 await until(()=>buttons('Reveal protected evidence')[0]?.disabled,'New actor inherited selected revision');
 check(revealCalls===3&&!text().includes('SYN-PRIVATE-REF'),'New actor inherited private value');mark('EMPLOYMENT_EVIDENCE_REVEAL');
 stage='DOCUMENT_PAGE_INTEGRITY';
 const documentKey=['hr1-a',actor,company,employee,'documents'];
 root.render(<QueryClientProvider client={client}><HrDocumentsPanel userId={actor} companyId={company} employeeId={employee} language="en" revalidating={false} canManage={false}/></QueryClientProvider>);
 await until(()=>documentReads===1&&idle()&&text().includes('Protected documents are unavailable'),'Malformed document page did not fail closed');
 check(buttons('Download').length===0,'Malformed attachment metadata rendered a download control');
 badDocumentPage=false;
 await client.invalidateQueries({queryKey:documentKey});
 await until(()=>documentReads===2&&idle()&&button('Download')&&text().includes('Version #1'),'Valid document metadata failed recovery');
 check(buttons('Download').length===1&&!text().includes('Version #2'),'Rejected metadata remained visible');
 mark('DOCUMENT_PAGE_INTEGRITY');
 document.body.dataset.result='PASS';
}
void main().catch(error=>{document.body.dataset.error=String(error);document.body.dataset.result='FAIL';});
