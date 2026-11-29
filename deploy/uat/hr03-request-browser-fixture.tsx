// Disposable synthetic transport for the real HR03 panel. Not native authorization evidence.
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {Hr03RequestPanel} from '/src/hr/Hr03RequestPanel.tsx';
import {setCsrfToken} from '/src/api/client.ts';

const id=n=>n.toString(16).padStart(8,'0')+'-0000-4000-8000-'+n.toString(16).padStart(12,'0');
const company=id(1), employee=id(2), leaveScope=id(3), otScope=id(4);
const actors={maker:id(5),first:id(6),second:id(7),outsider:id(8)};
const check=(v,m)=>{if(!v)throw Error(m);};
const equal=(a,b,m)=>check(JSON.stringify(a)===JSON.stringify(b),m);
const reply=(data,status=200)=>new Response(JSON.stringify(status<400?{data}:{code:'SYNTHETIC_DENIAL',detail:'Fixture denial'}),{status,headers:{'content-type':'application/json'}});
const rows=[], commands=[], reads=[], receipts=new Map();
let actor='maker',scope=leaveScope,revoked=false,loseNext=false,transportError='';
const kind=s=>s===leaveScope?'LEAVE':'OVERTIME';
const group=(s,requestId)=>rows.filter(r=>r.scope===s&&r.requestId===requestId).sort((a,b)=>b.version-a.version);
const projection=r=>{
 const {scope:ignored,approvalInstanceId:unused,...row}=r;
 const current=group(r.scope,r.requestId)[0]===r;
 const latestApproved=group(r.scope,r.requestId).find(x=>x.state==='APPROVED');
 const effective=actor==='maker'&&current&&['APPROVED','REJECTED'].includes(r.state)&&latestApproved&&latestApproved.operation!=='CANCELLATION'?latestApproved:null;
 return {...row,current,canReview:current&&r.state==='SUBMITTED'&&actor=== (r.step===1?'first':'second'),
 canResubmit:actor==='maker'&&current&&r.state==='RETURNED',canAmend:!!effective,
 effectiveApproved:effective?{revisionId:effective.revisionId,version:effective.version,leaveType:effective.leaveType,days:effective.days}:null,
 privateSentinel:'PRIVATE_SENTINEL_NOT_VISIBLE'};
};
function add(s,body,previous){
 const operation=body.operation==='RESUBMISSION'?previous.operation:body.operation;
 const r={scope:s,requestId:body.requestId,revisionId:body.revisionId,version:body.expectedVersion+1,operation,
 resubmittedFromRevisionId:body.operation==='RESUBMISSION'?previous.revisionId:null,leaveType:body.leaveType??null,reason:body.reason,
 state:'SUBMITTED',step:1,days:body.days.map(d=>({workDate:d.workDate,leavePortion:d.leavePortion??null,
 requestedOvertimeMinutes:d.requestedOvertimeMinutes??null,actualOvertimeMinutes:null})),decisions:[],approvalInstanceId:crypto.randomUUID()};
 rows.push(r);return r;
}
const seed=id(90);
for(let v=1;v<=3;v++){
 const r=add(leaveScope,{requestId:seed,revisionId:id(90+v),expectedVersion:v-1,operation:v===1?'REQUEST':'CORRECTION',leaveType:'SYNTHETIC',reason:'Seed history '+v,days:[{workDate:'2026-11-18',leavePortion:'FULL_DAY'}]},null);
 r.state='APPROVED';r.step=2;r.decisions=[{action:'APPROVE',actionAt:'2026-11-29T00:00:00Z',step:1,comment:null},{action:'APPROVE',actionAt:'2026-11-29T00:00:01Z',step:2,comment:null}];
}
window.fetch=async(url,options={})=>{
 try{
  const u=new URL(String(url),location.href),p=u.pathname.replace(/^\/api\/v1/,''),method=options.method??'GET';
  if(p==='/auth/csrf')return reply({csrfToken:'synthetic-csrf'});
  const match=/^\/hr\/request-scopes\/([^/]+)\/(requests|revisions\/([^/]+)\/decisions)$/.exec(p);
  check(match,'Unexpected transport '+method+' '+p);
  const s=match[1];check(s===scope,'Stale scope transport');
  if(revoked||actor==='outsider')return reply(null,404);
  if(method==='GET'){
   check(match[2]==='requests','Wrong GET');
   const q=Object.fromEntries(u.searchParams);reads.push({actor,scope:s,query:q});
   check(Object.keys(q).every(k=>['after','requestId','beforeVersion'].includes(k))&&!Object.values(q).includes('undefined'),'Invalid pagination keys');
   check(!(q.after&&q.requestId)&&(!q.beforeVersion||q.requestId),'Mixed pagination modes');
   let visible=rows.filter(r=>r.scope===s&&(actor==='maker'||r.state==='SUBMITTED'&&r.step===(actor==='first'?1:2)||r.decisions.some(d=>d.step===(actor==='first'?1:2))));
   if(q.requestId)visible=visible.filter(r=>r.requestId===q.requestId&&(!q.beforeVersion||r.version<Number(q.beforeVersion))).sort((a,b)=>b.version-a.version);
   else {visible=visible.slice().reverse();if(q.after){const i=visible.findIndex(r=>r.revisionId===q.after);check(i>=0,'Unknown cursor');visible=visible.slice(i+1);}}
   // Small deterministic pages exercise both cursor modes without 51 records.
   const items=visible.slice(0,2).map(projection);
   return reply({employeeId:employee,employeeCode:s===leaveScope?'LEAVE-SYN':'OT-SYN',employeeName:'Synthetic worker',kind:kind(s),canMake:actor==='maker',items,
    nextCursor:!q.requestId&&visible.length>2?items.at(-1).revisionId:null,nextBeforeVersion:q.requestId&&visible.length>2?items.at(-1).version:null});
  }
  check(method==='POST','Unexpected method');check(new Headers(options.headers).get('X-CSRF-Token')==='synthetic-csrf','Missing CSRF');
  const body=JSON.parse(String(options.body)),key=actor+'|'+s+'|'+(match[3]??body.revisionId)+'|'+(match[3]?body.expectedStep:'submit');
  commands.push({actor,scope:s,route:match[2],body:structuredClone(body)});
  const old=receipts.get(key);
  if(old){equal(body,old.body,'Changed replay');return reply(old.receipt,201);}
  let receipt;
  if(match[2]==='requests'){
   check(actor==='maker'&&body.employeeId===employee&&typeof body.revisionId==='string'&&typeof body.requestId==='string'&&body.reason.trim(),'Wrong maker command');
   const prev=group(s,body.requestId)[0];check(body.expectedVersion===(prev?.version??0),'Wrong expected version');
   check(body.days.length&&new Set(body.days.map(d=>d.workDate)).size===body.days.length,'Wrong days');
   if(body.operation==='REQUEST')check(!prev,'Duplicate request');
   if(body.operation==='RESUBMISSION')check(prev?.state==='RETURNED','Wrong resubmission');
   if(body.operation==='CORRECTION'||body.operation==='CANCELLATION'){
    const effective=group(s,body.requestId).find(r=>r.state==='APPROVED');check(effective&&effective.operation!=='CANCELLATION','No effective base');
    if(body.operation==='CANCELLATION')equal(body.days,effective.days.map(d=>kind(s)==='LEAVE'?{workDate:d.workDate,leavePortion:d.leavePortion}:{workDate:d.workDate,requestedOvertimeMinutes:d.requestedOvertimeMinutes}),'Cancellation must use approved facts');
   }
   const row=add(s,body,prev);receipt={requestId:row.requestId,revisionId:row.revisionId,version:row.version,approvalInstanceId:row.approvalInstanceId};
  }else{
   const row=rows.find(r=>r.scope===s&&r.revisionId===match[3]);check(row&&group(s,row.requestId)[0]===row&&row.state==='SUBMITTED','Wrong review revision');
   check(actor===(row.step===1?'first':'second')&&body.expectedStep===row.step&&body.expectedVersion===row.version,'Wrong review step');
   check(['APPROVE','RETURN','REJECT'].includes(body.action)&&(body.action==='APPROVE'||body.reason?.trim()),'Wrong decision');
   row.decisions.push({action:body.action,actionAt:'2026-11-29T00:00:00Z',step:row.step,comment:body.reason??null});
   if(body.action==='RETURN')row.state='RETURNED';else if(body.action==='REJECT')row.state='REJECTED';else if(row.step===2)row.state='APPROVED';else row.step++;
   receipt={revisionId:row.revisionId,approvalInstanceId:row.approvalInstanceId,recordedAction:body.action};
  }
  receipts.set(key,{body:structuredClone(body),receipt});
  if(loseNext){loseNext=false;return reply(null,503);}
  return reply(receipt,201);
 }catch(e){transportError=String(e);return reply(null,500);}
};
setCsrfToken('synthetic-csrf');
const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
function App(){
 const [view,setView]=useState({actor,scope});
 const switchTo=(a,s)=>{actor=a;scope=s;revoked=false;setView({actor,scope});};
 const user={id:actors[view.actor],companyId:company,email:'fixture@example.invalid',displayName:view.actor,roleCodes:[view.actor],
 permissions:view.actor==='maker'?['hr.request.synthetic.make']:view.actor==='outsider'?[]:['hr.request.synthetic.review']};
 return <QueryClientProvider client={client}><div data-testid="fixture-controls">
 {Object.keys(actors).map(a=><button key={a} onClick={()=>switchTo(a,scope)}>{a}</button>)}
 <button onClick={()=>switchTo(actor,leaveScope)}>Leave scope</button><button onClick={()=>switchTo(actor,otScope)}>OT scope</button>
 <button onClick={()=>{revoked=true;}}>Revoke fixture access</button><button onClick={()=>{loseNext=true;}}>Lose next receipt</button>
 </div><Hr03RequestPanel user={user} scopeId={view.scope} language="en"/></QueryClientProvider>;
}
window.hr03Fixture={snapshot:()=>structuredClone({rows,commands,reads,transportError,actor,scope,seed})};
createRoot(document.getElementById('root')).render(<App/>);
