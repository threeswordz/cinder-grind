// New actual role-safe HR surfaces; no preceding browser journeys.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {HrIdentityLink} from '/src/hr/HrIdentityLink.tsx';
import {HrPrivatePanel} from '/src/hr/HrPrivatePanel.tsx';
import {setCsrfToken} from '/src/api/client.ts';
const uuid=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const company=uuid('1'),source=uuid('2'),employee=uuid('3'),actor=uuid('4'),prior=uuid('5'),revision=uuid('6');
const permissions=['hr.identity.manage','hr.employment.view','hr.identity.view','hr.bank.view','hr.bank.manage'];
const root=createRoot(document.getElementById('root')),queryClient=new QueryClient({defaultOptions:{queries:{retry:false}}});
const fullChoice={id:source,companyCode:'SYN-SOURCE',companyName:'Synthetic source Company',categories:['identity','employment'],permissions:['hr.identity.manage','hr.employment.view']};
const limited={...fullChoice,categories:['identity'],permissions:['hr.identity.manage']};
let choices=[fullChoice],revalidating=false,mode='lost',view='link',canRevealReason=false,linkAttempts=[],privateAttempts=[],directoryReads=0,reasonReads=0,transportError='',refreshes=0,privateVersion=1;
const check=(condition,message)=>{if(!condition)throw Error(message);};
const response=(data,status=200)=>new Response(JSON.stringify(status<400?{data}:{code:'SYNTHETIC',detail:'Synthetic response'}),{status,headers:{'content-type':'application/json'}});
window.fetch=async(url,options={})=>{
 try{
   const p=new URL(String(url),location.href).pathname.replace(/^\/api\/v1/,'');
   check(options.credentials==='include','Missing credentials');
   if(p==='/auth/csrf')return response({csrfToken:'synthetic-csrf'});
   if(p==='/hr/companies/'+source+'/employees'){
     directoryReads++;check(choices.some(c=>c.categories.includes('employment')),'Forbidden directory request');
     return response({items:[{id:prior,employeeCode:'SYN-PRIOR',employeeName:'Synthetic previous employee',jobTitle:null,isActive:false}],nextCursor:null});
   }
   const prefix='/hr/companies/'+company+'/employees/'+employee;
   if(options.method==='POST')check(new Headers(options.headers).get('X-CSRF-Token')==='synthetic-csrf','Missing CSRF');
   if(p===prefix+'/person-link/status'&&options.method==='POST'){check(JSON.stringify(JSON.parse(options.body))===JSON.stringify({companyId:source,employeeId:prior}),'Wrong exact pair query');return response({status:'LINKED'},201);}
   if(p===prefix+'/person-link'&&options.method==='POST'){linkAttempts.push(options.body);return mode==='lost'?response(null,503):response({id:employee,version:1},201);}
   if(p===prefix+'/private/bank')return response({version:privateVersion,values:{bankName:'••••'}});
   if(p===prefix+'/private/bank/history')return response(Array.from({length:privateVersion},(_,i)=>({id:i===0?revision:uuid('7'),version:i+1,actorUserId:actor,createdAt:'2026-12-03T00:00:00Z'})));
   if(p===prefix+'/private/bank/reason'){reasonReads++;check(canRevealReason,'Reason requested without dual view');return response({reason:'SYNTHETIC_R5_PRIVATE_REASON'},201);}
   if(p===prefix+'/private/bank/revisions'){privateAttempts.push(options.body);if(mode==='lost')return response(null,503);privateVersion=2;return response({id:uuid('7'),version:2},201);}
   throw Error('Unexpected route '+p);
 }catch(error){transportError=String(error);return response(null,500);}
};
setCsrfToken(null);
const draw=()=>root.render(<QueryClientProvider client={queryClient}>{view==='link'?
 <HrIdentityLink key="link" userId={actor} homeCompanyId={company} actorPermissions={permissions} companyId={company} employeeId={employee} language="en" sources={choices} revalidating={revalidating} refresh={()=>{refreshes++;}}/>:
 <HrPrivatePanel key="private" userId={actor} companyId={company} employeeId={employee} category="bank" language="en" canManage={true} canRevealReason={canRevealReason} revalidating={revalidating} refreshAuthority={()=>{refreshes++;}}/>}</QueryClientProvider>);
const text=()=>document.getElementById('root').textContent??'';
const buttons=label=>[...document.querySelectorAll('#root button')].filter(n=>n.textContent.trim()===label);
const button=label=>buttons(label).find(n=>!n.disabled);
const field=label=>[...document.querySelectorAll('#root input,#root textarea')].find(n=>[...n.labels??[]].some(l=>l.textContent.replace(/\s*\*\s*$/,'').trim()===label)&&n.getClientRects().length);
const pause=()=>new Promise(resolve=>setTimeout(resolve,40));
async function until(fn,message){for(let i=0;i<250;i++){if(transportError)throw Error(transportError);const value=fn();if(value)return value;await pause();}throw Error(message+'; UI: '+text().slice(-700));}
let serial=0,stage='LINK';
async function input(node,value){
 check(node?.isConnected,'Missing trusted input target '+stage);
 const request={id:++serial,node,value,stage,target:node.tagName+' '+(node.textContent??'').slice(0,80),done:false,error:null,trusted:false};
 const listener=event=>{if(event.isTrusted)request.trusted=true;};
 if(typeof value==='string')node.addEventListener('input',listener);
 window.__hrR5Input=request;
 try{await until(()=>request.done,'Trusted input timeout');check(!request.error,String(request.error));}
 finally{node.removeEventListener('input',listener);delete window.__hrR5Input;}
}
const fill=async(label,value)=>input(await until(()=>{const n=field(label);return n&&!n.disabled?n:null;},'Missing '+label),value);
const click=async label=>input(await until(()=>button(label),'Missing '+label));
const select=label=>[...document.querySelectorAll('#root [role=combobox]')].find(n=>(n.getAttribute('aria-labelledby')??'').split(/\s+/).some(id=>document.getElementById(id)?.textContent.trim()===label)&&n.getAttribute('aria-disabled')!=='true');
async function choose(label,value){
 const el=await until(()=>select(label),'Missing '+label);await input(el);
 const option=await until(()=>{const menu=el.getAttribute('aria-expanded')==='true'?document.getElementById(el.getAttribute('aria-controls')):null;return [...(menu?.querySelectorAll('[role=option]')??[])].find(n=>n.textContent.includes(value));},'Missing option '+value);
 await input(option);await until(()=>![...document.querySelectorAll('[role=listbox]')].some(n=>n.getClientRects().length),'Menu did not close');
}
async function main(){
 draw();await choose('Source Company','SYN-SOURCE');await choose('Choose existing employee','SYN-PRIOR');
 check(field('Source employee UUID').value===prior,'Selected exact source ID not applied');
 await fill('Verification reason','Synthetic verified linkage');await click('Record verified link');
 await until(()=>linkAttempts.length===1&&button('Retry exact link'),'Pending link receipt missing');
 check(field('Source employee UUID').disabled&&field('Verification reason').disabled,'Pending link editable');
 await click('Check existing relationship');await until(()=>text().includes('These records are linked.')&&button('Retry exact link'),'Status incorrectly settled pending write');
 revalidating=true;draw();await until(()=>buttons('Retry exact link')[0]?.disabled,'Link not held on revalidation');
 revalidating=false;mode='success';draw();await click('Retry exact link');
 await until(()=>text().includes('Verified link recorded.'),'Exact link success missing');
 check(linkAttempts.length===2&&linkAttempts[0]===linkAttempts[1],'Link replay body changed');
 console.log('HR_R5_JOURNEY EXISTING_LINK_EXACT_REPLAY');
 stage='DIRECTORY_SCOPE';choices=[limited];draw();await choose('Source Company','SYN-SOURCE');const reads=directoryReads;
 await until(()=>field('Source employee UUID')&&!select('Choose existing employee'),'Directory remained available without employment grant');
 await fill('Source employee UUID',prior);await fill('Verification reason','Synthetic scope withdrawal');
 choices=[];draw();await until(()=>text().includes('Access changed. Draft cleared.')&&!button('Record verified link'),'Revoked source draft survived');
 check(directoryReads===reads&&linkAttempts.length===2,'Unauthorized directory or link request');
 console.log('HR_R5_JOURNEY SOURCE_DIRECTORY_AUTHORITY');
 stage='PRIVATE_REASON';view='private';draw();await until(()=>button('Reveal version'),'Private metadata missing');
 check(!buttons('Reveal correction reason').length&&reasonReads===0,'Reason action exposed without identity view');
 canRevealReason=true;draw();await click('Reveal correction reason');await until(()=>text().includes('SYNTHETIC_R5_PRIVATE_REASON'),'Reason not displayed');
 canRevealReason=false;draw();await until(()=>!text().includes('SYNTHETIC_R5_PRIVATE_REASON')&&!buttons('Reveal correction reason').length,'Private reason remained visible after revocation');
 check(reasonReads===1,'Unexpected reason count');console.log('HR_R5_JOURNEY PRIVATE_REASON_REVOCATION');
 stage='PRIVATE_REPLAY';mode='lost';await fill('New private value','Synthetic updated bank');await fill('Reason for correction','Synthetic private edit');await click('Save protected revision');
 await until(()=>privateAttempts.length===1&&button('Retry exact private revision'),'Private pending receipt missing');
 check(field('New private value').disabled&&field('Reason for correction').disabled,'Private pending draft editable');
 mode='success';await click('Retry exact private revision');
 await until(()=>text().includes('Protected revision saved.')&&text().includes('Current version: 2'),'Private replay not settled');
 check(privateAttempts.length===2&&privateAttempts[0]===privateAttempts[1],'Private exact body changed');
 console.log('HR_R5_JOURNEY PRIVATE_EXACT_REPLAY');
 document.body.dataset.result='PASS';
}
void main().catch(error=>{document.body.dataset.error=String(error);document.body.dataset.result='FAIL';});
