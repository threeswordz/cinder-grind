// New actual registration component only. No prior Round2 browser journeys.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {HrCreateEmployee} from '/src/hr/HrCreateEmployee.tsx';
import {setCsrfToken} from '/src/api/client.ts';
const uuid=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const company=uuid('1'),source=uuid('2'),employee=uuid('3'),actorA=uuid('4'),actorB=uuid('5'),created=uuid('6');
const root=createRoot(document.getElementById('root'));
const choice={id:source,companyCode:'SYN-SOURCE',companyName:'Synthetic previous Company',categories:['identity'],permissions:['hr.identity.manage']};
let actor=actorA,identitySources=[choice],revalidating=false,mode='lost',attempts=[],successes=0,refreshes=0,refreshResult=true,transportError='';
const check=(condition,message)=>{if(!condition)throw Error(message);};
const response=(data,status=200)=>new Response(JSON.stringify(status<400?{data}:{code:'SYNTHETIC',detail:'Synthetic response'}),{status,headers:{'content-type':'application/json'}});
window.fetch=async(url,options={})=>{
 try{
   const p=new URL(String(url),location.href).pathname.replace(/^\/api\/v1/,'');
   check(options.credentials==='include','Missing credentials');
   if(p==='/auth/csrf')return response({csrfToken:'synthetic-csrf'});
   check(p==='/hr/companies/'+company+'/employees'&&options.method==='POST','Unexpected route');
   check(new Headers(options.headers).get('X-CSRF-Token')==='synthetic-csrf','Missing CSRF');
   attempts.push({actor,raw:options.body,body:JSON.parse(options.body)});
   return mode==='lost'?response(null,503):mode==='denied'?response(null,403):response({id:created,version:1},201);
 }catch(error){transportError=String(error);return response(null,500);}
};
setCsrfToken(null);
const draw=()=>root.render(<HrCreateEmployee key={actor+':'+company} companyId={company} language="en" identitySources={identitySources} revalidating={revalidating} onCreated={()=>{successes++;}} refreshAuthority={async()=>{refreshes++;return refreshResult;}}/>);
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
async function draft(code){
 await fill('Employee code',code);await fill('Employee name','Synthetic linked employee');await date();
 await fill('Verified hiring approval reference','SYN-APP');await fill('Registration reason','Synthetic registration');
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
 check(attempts.length===3&&!button('Create employee'),'Revoked body reused after regrant');console.log('HR_R4_JOURNEY LINKED_REGISTRATION_SOURCE_REVOCATION');
 stage='ACTOR_ISOLATION';await draft('SYN-ACTOR-A');await click('Create employee');await until(()=>attempts.length===4&&button('Retry exact registration'),'Actor A pending missing');
 const previous=field('Employee code');actor=actorB;draw();
 await until(()=>!previous.isConnected&&field('Employee code')?.value===''&&!button('Retry exact registration'),'Actor B inherited registration');
 check(attempts.length===4&&!button('Create employee'),'Actor B reused prior request');console.log('HR_R4_JOURNEY LINKED_REGISTRATION_ACTOR_ISOLATION');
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
 document.body.dataset.result='PASS';
}
void main().catch(error=>{document.body.dataset.error=String(error);document.body.dataset.result='FAIL';});
