// Actual registration component, then the actual HR workspace that contains it.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {HrCreateEmployee} from '/src/hr/HrCreateEmployee.tsx';
import {HrWorkspace} from '/src/hr/HrWorkspace.tsx';
import {setCsrfToken} from '/src/api/client.ts';
const uuid=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const company=uuid('1'),source=uuid('2'),employee=uuid('3'),actorA=uuid('4'),actorB=uuid('5'),created=uuid('6');
const root=createRoot(document.getElementById('root'));
const choice={id:source,companyCode:'SYN-SOURCE',companyName:'Synthetic previous Company',categories:['identity'],permissions:['hr.identity.manage']};
let actor=actorA,identitySources=[choice],revalidating=false,mode='lost',attempts=[],successes=0,refreshes=0,refreshResult=true,transportError='',server=null;
const check=(condition,message)=>{if(!condition)throw Error(message);};
const response=(data,status=200)=>new Response(JSON.stringify(status<400?{data}:{code:'SYNTHETIC',detail:'Synthetic response'}),{status,headers:{'content-type':'application/json'}});
window.fetch=async(url,options={})=>{
 try{
   const p=new URL(String(url),location.href).pathname.replace(/^\/api\/v1/,'');
   check(options.credentials==='include','Missing credentials');
   if(p==='/auth/csrf')return response({csrfToken:'synthetic-csrf'});
   if(server)return await server(p,options);
   check(p==='/hr/companies/'+company+'/employees'&&options.method==='POST','Unexpected route');
   check(new Headers(options.headers).get('X-CSRF-Token')==='synthetic-csrf','Missing CSRF');
   attempts.push({actor,raw:options.body,body:JSON.parse(options.body)});
   return mode==='lost'?response(null,503):mode==='denied'?response(null,403):response({id:created,version:1},201);
 }catch(error){transportError=String(error);return response(null,500);}
};
setCsrfToken(null);
const draw=()=>root.render(<HrCreateEmployee key={actor+':'+company} userId={actor} employeeListReady companyId={company} language="en" identitySources={identitySources} revalidating={revalidating} onCreated={()=>{successes++;}} refreshAuthority={async()=>{refreshes++;return refreshResult;}}/>);
const text=()=>document.getElementById('root').textContent??'';
const buttons=label=>[...document.querySelectorAll('#root button')].filter(n=>n.textContent.trim()===label);
const button=label=>buttons(label).find(n=>!n.disabled);
const field=label=>[...document.querySelectorAll('#root input')].find(n=>[...n.labels??[]].some(l=>l.textContent.replace(/\s*\*\s*$/,'').trim()===label)&&n.getClientRects().length);
const pause=()=>new Promise(resolve=>setTimeout(resolve,40));
async function until(fn,message){for(let i=0;i<250;i++){if(transportError)throw Error(transportError);const value=fn();if(value)return value;await pause();}throw Error(message+'; UI: '+text().slice(-700));}
let serial=0,stage='LINKED_REGISTRATION';
async function input(node,value){
 check(node?.isConnected,'Missing trusted input target '+stage);
 const request={id:++serial,node,value,stage,target:node.tagName+' '+(node.textContent??'').slice(0,80),done:false,error:null,trusted:false};
 const listener=event=>{if(event.isTrusted)request.trusted=true;};
 if(typeof value==='string')node.addEventListener('input',listener);
 window.__hrR4Input=request;
 try{await until(()=>request.done,'Trusted input timeout');check(!request.error,String(request.error));}
 finally{node.removeEventListener('input',listener);delete window.__hrR4Input;}
}
const fill=async(label,value)=>input(await until(()=>{const n=field(label);return n&&!n.disabled?n:null;},'Missing '+label),value);
const click=async label=>input(await until(()=>button(label),'Missing '+label));
async function date(){
 const el=await until(()=>field('Start date'),'Missing date');
 // Fixture sets native date value; user interaction of all submit/retry controls
 // and ordinary text inputs is exercised through real trusted CDP input.
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'2026-12-01');
 el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));
 await until(()=>field('Start date')?.value==='2026-12-01','Date fixture failed');
}
async function draft(code,linked=true){
 await fill('Employee code',code);await fill('Employee name','Synthetic linked employee');await date();
 await fill('Verified hiring approval reference','SYN-APP');await fill('Registration reason','Synthetic registration');
 if(!linked){await until(()=>button('Create employee'),'Registration invalid');return;}
 // MUI renders an empty value as a zero-width placeholder, not the empty
 // MenuItem's em dash. Locate the actual labeled control and its own menu.
 const sourceSelect=await until(()=>[...document.querySelectorAll('#root [role=combobox]')].find(n=>
   (n.getAttribute('aria-labelledby')??'').split(/\s+/).some(id=>document.getElementById(id)?.textContent.trim()==='Previous Company')
   &&n.getAttribute('aria-disabled')!=='true'),'Missing source choice');
 await input(sourceSelect);
 const option=await until(()=>{
   const menu=sourceSelect.getAttribute('aria-expanded')==='true'?document.getElementById(sourceSelect.getAttribute('aria-controls')):null;
   return [...(menu?.querySelectorAll('[role=option]')??[])].find(n=>n.textContent.includes('SYN-SOURCE'));
 },'Missing previous Company option');
 await input(option);
 await until(()=>field('Previous employee UUID')&&![...document.querySelectorAll('[role=listbox]')].some(n=>n.getClientRects().length),'Previous Company selection not settled');
 await fill('Previous employee UUID',employee);await fill('Link verification reason','Verified synthetic previous episode');
 await until(()=>button('Create employee'),'Registration invalid');
}
async function main(){
 draw();await until(()=>field('Employee code'),'Registration form missing');
 check(!text().includes('Required.'),'Untouched form shows missing-value errors');
 await fill('Employee code','SYN-REHIRE');await until(()=>text().includes('Required.'),'Started form hides missing values');
 console.log('HR_R4_JOURNEY REGISTRATION_VALIDATION_FEEDBACK');
 await draft('SYN-REHIRE');await click('Create employee');
 await until(()=>attempts.length===1&&button('Retry exact registration')&&text().includes('Outcome uncertain.'),'Lost registration receipt not retained');
 check(field('Employee code').disabled&&field('Link verification reason').disabled,'Pending request remains editable');
 check(JSON.stringify(attempts[0].body.predecessor)===JSON.stringify({companyId:source,employeeId:employee,verificationReason:'Verified synthetic previous episode'}),'Wrong predecessor body');
 revalidating=true;draw();await until(()=>buttons('Retry exact registration')[0]?.disabled,'Revalidation did not disable retry');
 revalidating=false;mode='success';draw();await click('Retry exact registration');
 await until(()=>successes===1&&text().includes('Employee successfully registered.')&&field('Employee code')?.value==='','Successful retry not settled');
 check(attempts.length===2&&attempts[0].raw===attempts[1].raw,'Exact retry changed body');
 console.log('HR_R4_JOURNEY LINKED_REGISTRATION_EXACT_REPLAY');
 stage='SOURCE_REVOCATION';mode='lost';await draft('SYN-SECOND');await click('Create employee');
 await until(()=>attempts.length===3&&button('Retry exact registration'),'Second pending body missing');
 identitySources=[];draw();
 await until(()=>!field('Previous employee UUID')&&!button('Retry exact registration')&&text().includes('Access changed; draft cleared.'),'Revoked source retained retry');
 identitySources=[choice];draw();await until(()=>field('Employee code')?.value===''&&text().includes('Verified previous employment'),'Regrant did not reset draft');
 const relocked=()=>field('Employee code')?.disabled&&text().includes('Outcome uncertain.')&&!button('Create employee');
 check(attempts.length===3&&relocked(),'Revoked source unlocked an uncertain registration');
 await click('Discard draft and refresh');await until(()=>!field('Employee code').disabled&&!text().includes('Outcome uncertain.'),'Revoked registration did not reconcile');console.log('HR_R4_JOURNEY LINKED_REGISTRATION_SOURCE_REVOCATION');
 stage='ACTOR_ISOLATION';await draft('SYN-ACTOR-A');await click('Create employee');await until(()=>attempts.length===4&&button('Retry exact registration'),'Actor A pending missing');
 const previous=field('Employee code');actor=actorB;draw();
 await until(()=>!previous.isConnected&&field('Employee code')?.value===''&&!button('Retry exact registration'),'Actor B inherited registration');
 check(attempts.length===4&&!button('Create employee')&&!field('Employee code').disabled&&!text().includes('Outcome uncertain.'),'Actor B inherited the prior request or its lock');console.log('HR_R4_JOURNEY LINKED_REGISTRATION_ACTOR_ISOLATION');
 // An unresolved outcome stays locked until the employee list really refreshes.
 stage='UNCERTAIN_RECONCILIATION';
 const lockedUncertain=()=>field('Employee code')?.value===''&&field('Employee code').disabled&&text().includes('Outcome uncertain.')&&!buttons('Retry exact registration').length&&!button('Create employee');
 const refresh=async()=>{const before=refreshes;await click('Discard draft and refresh');await until(()=>refreshes===before+1&&button('Discard draft and refresh'),'Refresh not requested');};
 const visibility=async state=>{Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>state});document.dispatchEvent(new Event('visibilitychange'));await pause();};
 await draft('SYN-UNCERTAIN');await click('Create employee');await until(()=>attempts.length===5&&button('Retry exact registration'),'Uncertain pending missing');
 refreshResult=false;await refresh();await until(lockedUncertain,'Failed refresh unlocked registration');
 await visibility('hidden');await visibility('visible');await until(lockedUncertain,'Hidden page unlocked registration');
 refreshResult=true;await refresh();
 await until(()=>field('Employee code')?.value===''&&!field('Employee code').disabled&&!text().includes('Outcome uncertain.'),'Successful refresh did not unlock registration');
 await draft('SYN-HIDDEN');await click('Create employee');await until(()=>attempts.length===6&&button('Retry exact registration'),'Concealed pending missing');
 await visibility('hidden');await visibility('visible');await until(lockedUncertain,'Concealed uncertain registration not locked');
 await refresh();await until(()=>!field('Employee code').disabled&&!text().includes('Outcome uncertain.'),'Concealed registration did not reconcile');
 check(attempts.length===6,'Reconciliation sent a registration');console.log('HR_R4_JOURNEY LINKED_REGISTRATION_UNCERTAIN_RECONCILIATION');
 await workspaceJourneys();
 document.body.dataset.result='PASS';
}
// The whole HR workspace: whatever removes the form, an unknown result stays
// locked until the employee list is really refreshed. The first request saves
// the employee and then loses its reply, so an unlocked form means a duplicate.
async function workspaceJourneys(){
 const user=uuid('7'),other=uuid('8'),client=new QueryClient({defaultOptions:{queries:{retry:false}}});
 const employment=['hr.employment.view','hr.employment.manage'],identity='hr.identity.manage';
 let companiesFail=false,listFail=false,sourceAllowed=true,reply='lost',held=null,posts=0,saved=[];
 server=async(p,options)=>{
  const method=options.method??'GET';
  if(p==='/hr/companies'&&method==='GET')return companiesFail?response(null,503):response([
   {id:company,companyCode:'SYN-A',companyName:'Synthetic A',categories:['employment','identity'],permissions:[...employment,identity]},
   {id:other,companyCode:'SYN-B',companyName:'Synthetic B',categories:['employment'],permissions:employment},
   ...(sourceAllowed?[{...choice}]:[])]);
  if(/^\/hr\/companies\/[^/]+\/employees$/.test(p)&&method==='GET')
   return listFail?response(null,503):response({items:p.includes(company)?saved:[],nextCursor:null});
  if(/^\/hr\/companies\/[^/]+\/deadlines$/.test(p)&&method==='GET')return response({today:'2026-01-01',canManage:true,due:[],later:[],missingEnd:[],people:[],closed:[]});
  check(p==='/hr/companies/'+company+'/employees'&&method==='POST','Unexpected workspace route '+method+' '+p);
  posts++;const body=JSON.parse(options.body);
  if(reply==='missing')return response(null,404);
  if(reply==='refused')return response(null,409);
  if(reply==='held')await new Promise(resolve=>{held=resolve;});
  if(!saved.some(row=>row.employeeCode===body.employeeCode))
   saved=[...saved,{id:uuid('9').slice(0,-4)+String(saved.length).padStart(4,'0'),employeeCode:body.employeeCode,employeeName:body.employeeName,jobTitle:null,isActive:true}];
  return reply==='held'?response({id:saved.at(-1).id,version:1},201):response(null,503);
 };
 const show=()=>root.render(<QueryClientProvider client={client}><HrWorkspace user={{id:user,companyId:company,email:'synthetic@example.invalid',displayName:'Synthetic',roleCodes:['SYN'],permissions:[...employment,identity]}}/></QueryClientProvider>);
 const open=()=>field('Employee code')&&!field('Employee code').disabled&&!text().includes('Outcome uncertain.');
 const locked=()=>field('Employee code')?.disabled&&field('Employee code').value===''&&text().includes('Outcome uncertain.')&&!button('Create employee')&&!button('Retry exact registration');
 const poll=()=>client.refetchQueries({queryKey:['hr1-a',user,company,'companies']});
 const goneAndBack=async()=>{await until(()=>!field('Employee code'),stage+': form stayed during Company failure');companiesFail=false;await poll();};
 const pickCompany=async name=>{
  const select=await until(()=>[...document.querySelectorAll('#root [role=combobox]')].find(n=>(n.getAttribute('aria-labelledby')??'').split(/\s+/).some(id=>document.getElementById(id)?.textContent.trim()==='HR Company')&&n.getAttribute('aria-disabled')!=='true'),'Missing Company choice');
  await input(select);
  await input(await until(()=>[...document.querySelectorAll('[role=option]')].find(n=>n.textContent.includes(name)),'Missing Company option'));
  await until(()=>![...document.querySelectorAll('[role=listbox]')].some(n=>n.getClientRects().length),'Company selection not settled');
 };
 const reconcile=async()=>{await click('Discard draft and refresh');await until(open,stage+': fresh employee list did not unlock');};
 let count=0;
 const journey=async(name,run,linked=false)=>{
  stage='WORKSPACE_'+name;reply='lost';const before=posts,code='SYN-W'+(++count);
  await until(open,stage+': form not ready');await draft(code,linked);await click('Create employee');
  await until(()=>button('Retry exact registration')&&text().includes('Outcome uncertain.'),stage+': lost reply not retained');
  await run();await until(locked,stage+': uncertain registration unlocked');
  check(posts===before+(name.startsWith('RETRY_')?2:1)&&saved.filter(row=>row.employeeCode===code).length===1,stage+': unexpected registration');
  await reconcile();await until(()=>text().includes(code),stage+': saved employee not listed');
  console.log('HR_R4_JOURNEY '+stage);
 };
 show();await until(()=>text().includes('HR Company')&&open(),'Workspace registration missing');
 await journey('COMPANY_REFRESH_FAILED',async()=>{companiesFail=true;await click('Discard draft and refresh');await goneAndBack();});
 await journey('BACKGROUND_COMPANY_FAILED',async()=>{companiesFail=true;await poll();await goneAndBack();});
 await journey('EMPLOYEE_LIST_STILL_FAILING',async()=>{
  companiesFail=listFail=true;await click('Discard draft and refresh');await goneAndBack();
  await until(()=>button('Discard draft and refresh'),'Refresh unavailable');await click('Discard draft and refresh');
  await until(()=>button('Discard draft and refresh')&&locked(),stage+': failed list unlocked');listFail=false;
 });
 await journey('COMPANY_SWITCH',async()=>{await pickCompany('SYN-B');await until(open,'Other Company inherited the lock');await pickCompany('SYN-A');});
 await journey('LEFT_HR_AND_RETURNED',async()=>{root.render(null);await until(()=>!field('Employee code'),'Workspace still mounted');show();});
 await journey('RETRY_NOT_FOUND',async()=>{reply='missing';await click('Retry exact registration');await until(()=>text().includes('Access changed; draft cleared.'),'Refused retry not reported');});
 await journey('RETRY_REFUSED',async()=>{reply='refused';await click('Retry exact registration');await until(()=>text().includes('Registration rejected.'),'Refused retry not reported');});
 await journey('PREVIOUS_COMPANY_REVOKED',async()=>{sourceAllowed=false;await poll();await until(()=>text().includes('Access changed; draft cleared.'),'Revocation not reported');sourceAllowed=true;await poll();},true);
 // A refused first attempt saved nothing, so it must not lock the form.
 stage='WORKSPACE_FIRST_ATTEMPT_REFUSED';reply='refused';await until(open,'Form not ready');await draft('SYN-REFUSED',false);await click('Create employee');
 await until(()=>text().includes('Registration rejected.')&&open(),'Definite refusal locked the form');console.log('HR_R4_JOURNEY '+stage);
 // A list read before the request finished cannot settle it.
 stage='WORKSPACE_REQUEST_STILL_SENDING';reply='held';await draft('SYN-HELD',false);await click('Create employee');await until(()=>held,'Request not sent');
 await pickCompany('SYN-B');await pickCompany('SYN-A');await until(locked,'Sending registration unlocked');
 await click('Discard draft and refresh');await until(()=>button('Discard draft and refresh'),'Early refresh unfinished');
 check(locked(),'A list read during sending unlocked registration');
 held();await until(()=>saved.some(row=>row.employeeCode==='SYN-HELD'),'Held registration not saved');await pause();
 check(locked(),'Late reply unlocked without a fresh list');await reconcile();await until(()=>text().includes('SYN-HELD'),'Held employee not listed');
 console.log('HR_R4_JOURNEY '+stage);
 // After a page reload the memory is gone, so registration waits for the list.
 stage='WORKSPACE_LIST_REQUIRED';root.render(null);await until(()=>!field('Employee code'),'Workspace still mounted');listFail=true;show();
 await until(()=>field('Employee code')&&button('Discard draft and refresh')&&text().includes('HR data is unavailable'),'Workspace did not return');
 check(field('Employee code').disabled,'Registration offered without an employee list');
 listFail=false;await reconcile();console.log('HR_R4_JOURNEY '+stage);
 server=null;
}
void main().catch(error=>{document.body.dataset.error=String(error);document.body.dataset.result='FAIL';});
