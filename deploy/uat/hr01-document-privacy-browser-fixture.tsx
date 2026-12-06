// Actual HrDocumentsPanel, React Query and MUI in Chromium; synthetic transport only.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {HrDocumentsPanel} from '/src/hr/HrDocumentsPanel.tsx';
import {setCsrfToken} from '/src/api/client.ts';

const id=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const company=id('1'),employee=id('2'),type=id('3'),documentId=id('4'),actorA=id('5'),actorB=id('6');
const companyRoute='/hr/companies/'+company,docsRoute=companyRoute+'/employees/'+employee+'/documents';
const check=(value,message)=>{if(!value)throw Error(message);};
const pause=()=>new Promise(resolve=>setTimeout(resolve,40));
const reply=(data,status=200)=>new Response(JSON.stringify(status<400?{data}:{code:'SYN_DENIED',detail:'Synthetic response'}),{status,headers:{'content-type':'application/json','cache-control':'private, no-store'}});
let mode='uncertain',actor=actorA,canManage=true,denyMetadata=false,attempts=[],refreshes=0,transportError='',version=1;
window.fetch=async(url,options={})=>{
 try{
  const p=new URL(String(url),location.href).pathname.replace(/^\/api\/v1/,'');
  const method=(options.method??'GET').toUpperCase();
  check(options.credentials==='include','Missing session credentials');
  if(p==='/auth/csrf'&&method==='GET')return reply({csrfToken:'synthetic-csrf'});
  if(p===docsRoute&&method==='GET')return denyMetadata?reply(null,403):reply({items:[{id:documentId,version,createdAt:'2026-12-02T00:00:00Z'}],nextCursor:null});
  if(p===companyRoute+'/document-types'&&method==='GET')return canManage?reply({items:[{id:type,documentTypeCode:'SYN',documentTypeName:'Synthetic evidence'}],nextCursor:null}):reply(null,403);
  if(p===docsRoute&&method==='POST'){
   check(new Headers(options.headers).get('X-CSRF-Token')==='synthetic-csrf','Missing CSRF');
   check(options.body instanceof FormData,'Expected FormData');
   const f=options.body.get('file');
   check(f instanceof File&&options.body.get('documentTypeId')===type,'Wrong upload body');
   const requestId=options.body.get('requestId'),expectedVersion=options.body.get('expectedVersion');
   check(typeof requestId==='string'&&requestId.length===36,'Missing retry identity');
   attempts.push({actor,requestId,expectedVersion,name:f.name,bytes:await f.text()});
   if(mode==='uncertain')return reply(null,503);
   if(mode==='denied')return reply(null,403);
   check(canManage&&!denyMetadata&&expectedVersion===String(version),'Stale or unauthorized upload');
   version++;return reply({id:documentId,version},201);
  }
  throw Error('Unexpected synthetic route '+method+' '+p);
 }catch(e){transportError=String(e);return reply(null,500);}
};
const root=createRoot(document.getElementById('root'));
const client=new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});
setCsrfToken(null);
const draw=()=>root.render(<QueryClientProvider client={client}><HrDocumentsPanel userId={actor} companyId={company} employeeId={employee} language="en" revalidating={false} canManage={canManage} refreshAuthority={()=>{refreshes++;}}/></QueryClientProvider>);
const text=()=>document.getElementById('root').textContent??'';
const button=label=>[...document.querySelectorAll('#root button')].find(n=>n.textContent.trim()===label&&!n.disabled);
const select=()=>document.querySelector('#root [role=combobox]');
const menu=()=>{const el=select(),controls=el?.getAttribute('aria-controls');return el?.getAttribute('aria-expanded')==='true'&&controls?document.getElementById(controls):null;};
const portalClosed=()=>select()?.getAttribute('aria-expanded')!=='true'&&![...document.querySelectorAll('[role=listbox]')].some(el=>el.getBoundingClientRect().width>0&&el.getBoundingClientRect().height>0);
const input=()=>document.querySelector('#root input[type=file]');
const selected=()=>document.querySelector('[data-testid=hr-selected-file-name]');
const idle=()=>client.getQueryCache().getAll().every(q=>q.state.fetchStatus==='idle');
async function until(fn,message){for(let i=0;i<240;i++){if(transportError)throw Error(transportError);if(fn())return;await pause();}throw Error(message+'; UI: '+text().slice(-800));}
let serial=0;
async function click(node){
 check(node?.isConnected,'Missing click target');
 const id=++serial;window.__hr01Input={id,node,done:false,error:null};
 await until(()=>window.__hr01Input?.id===id&&window.__hr01Input.done,'Trusted click timeout');
 const error=window.__hr01Input.error;delete window.__hr01Input;check(!error,String(error));
}
async function choose(){
 await until(()=>idle()&&select()&&input()&&portalClosed(),'Document choices did not load or prior menu still closing');
 await click(select());
 const option=()=>[...(menu()?.querySelectorAll('[role=option]')??[])].find(n=>n.textContent.trim()==='SYN — Synthetic evidence'&&n.getAttribute('aria-disabled')!=='true');
 await until(option,'Synthetic evidence option missing');await click(option());
 await until(()=>select()?.textContent.includes('Synthetic evidence')&&portalClosed(),'Evidence type was not selected or menu still closing');
}
async function file(name,bytes){
 await until(()=>input()&&!input().disabled,'File chooser unavailable');
 const dt=new DataTransfer();dt.items.add(new File([bytes],name,{type:'text/plain'}));
 const el=input();el.files=dt.files;el.dispatchEvent(new Event('change',{bubbles:true}));
 await until(()=>selected()?.textContent.includes(name)&&button('Encrypt and upload'),'File selection not retained');
}
async function upload(){await until(()=>idle()&&portalClosed()&&button('Encrypt and upload'),'Upload unavailable or prior menu still closing');await click(button('Encrypt and upload'));}
async function main(){
 draw();await choose();await file('synthetic-first.txt','synthetic private bytes');
 await upload();await until(()=>attempts.length===1&&button('Encrypt and upload')&&text().includes('Protected documents are unavailable'),'Uncertain upload did not settle');
 check(selected()?.textContent.includes('synthetic-first.txt'),'Uncertain response discarded retry');
 mode='denied';await upload();
 await until(()=>attempts.length===2&&refreshes===1&&!selected()&&idle(),'Definitive denial did not clear private draft and refresh authority');
 check(JSON.stringify(attempts[0])===JSON.stringify(attempts[1]),'Uncertain retry changed exact request body');
 check(!button('Encrypt and upload')&&input()?.files.length===0,'Denied draft still replayable');
 // Metadata stays readable while write permission is temporarily denied.
 canManage=false;draw();await until(()=>!input(),'Revoked manager still has file chooser');
 canManage=true;mode='success';draw();await choose();await file('synthetic-new.txt','fresh synthetic bytes');await upload();
 await until(()=>attempts.length===3&&text().includes('Protected document uploaded.')&&!selected(),'Fresh reauthorized upload did not succeed');
 check(attempts[2].requestId!==attempts[1].requestId&&attempts[2].bytes==='fresh synthetic bytes','Regrant reused denied request');
 await choose();await file('synthetic-staged.txt','staged private bytes');
 canManage=false;draw();await until(()=>!input(),'Manage revocation did not hide controls');
 canManage=true;draw();await until(()=>input()&&idle(),'Manage regrant did not render controls');
 check(!selected()&&input().files.length===0&&!button('Encrypt and upload'),'Manage regrant recovered stale file');
 await choose();await file('synthetic-metadata.txt','metadata private bytes');
 denyMetadata=true;await client.invalidateQueries({queryKey:['hr1-a',actor,company,employee,'documents']});
 await until(()=>!input()&&text().includes('Protected documents are unavailable'),'Metadata denial did not conceal controls');
 denyMetadata=false;await client.invalidateQueries({queryKey:['hr1-a',actor,company,employee,'documents']});
 await until(()=>input()&&idle(),'Metadata regrant did not restore controls');
 check(!selected()&&input().files.length===0&&!button('Encrypt and upload'),'Metadata regrant recovered stale file');
 await choose();await file('synthetic-actor.txt','actor private bytes');
 actor=actorB;draw();await until(()=>input()&&idle()&&!selected(),'Actor switch retained prior private file');
 check(input().files.length===0&&!button('Encrypt and upload')&&attempts.length===3,'Actor switch reused upload');
 document.body.dataset.result='PASS';
}
void main().catch(error=>{document.body.dataset.error=String(error);document.body.dataset.result='FAIL';});
