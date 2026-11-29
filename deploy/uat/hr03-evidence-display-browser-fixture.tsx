// Dedicated display-only fixture; no re-execution of earlier request browser journeys.
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {Hr03RequestPanel} from '/src/hr/Hr03RequestPanel.tsx';
const id=n=>n.toString(16).padStart(8,'0')+'-0000-4000-8000-'+n.toString(16).padStart(12,'0');
let mode='current',lang='en',actor='maker';
const dates=['2026-11-20','2026-11-21','2026-11-22'];
const rows=()=>[{revisionId:id(5),requestId:id(6),version:1,current:mode!=='historical',operation:'REQUEST',resubmittedFromRevisionId:null,leaveType:null,reason:'Synthetic display',state:'APPROVED',step:2,canReview:false,canResubmit:false,canAmend:false,effectiveApproved:null,
 days:dates.map(workDate=>({workDate,leavePortion:null,requestedOvertimeMinutes:90,actualOvertimeMinutes:null})),decisions:[],
 actualEvidence:dates.map((workDate,i)=>({workDate,capturedMinutes:i===2?null:i===0?60:0,status:i===2?(mode==='historical'?'NOT_AVAILABLE':'NOT_CAPTURED'):mode==='stale'?'STALE_SOURCE':mode==='historical'?'HISTORICAL_REQUEST':'CURRENT_SOURCE',privateSentinel:'PRIVATE_SENTINEL_NOT_VISIBLE'}))}];
window.fetch=async()=>new Response(JSON.stringify(mode==='revoked'?{code:'DENIED'}:{data:{employeeId:id(2),employeeCode:'OT-DISPLAY',employeeName:'Synthetic worker',kind:'OVERTIME',canMake:true,items:rows(),nextCursor:null,nextBeforeVersion:null}}),{status:mode==='revoked'?404:200,headers:{'content-type':'application/json'}});
const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
function App(){
 const [view,setView]=useState({lang,actor});
 const change=(m)=>{mode=m;};
 const language=l=>{lang=l;setView({lang,actor});};
 const outsider=()=>{actor='outsider';setView({lang,actor});};
 const user={id:id(actor==='maker'?1:9),companyId:id(3),email:'fixture@example.invalid',displayName:actor,roleCodes:[actor],permissions:actor==='maker'?['hr.request.synthetic.make']:[]};
 return <QueryClientProvider client={client}><div data-testid="fixture-controls">
 <button onClick={()=>change('stale')}>Stale</button><button onClick={()=>change('historical')}>Historical</button><button onClick={()=>change('revoked')}>Revoke</button>
 <button onClick={()=>language('th')}>Thai</button><button onClick={()=>language('zh-TW')}>Chinese</button><button onClick={()=>language('en')}>English</button><button onClick={outsider}>Outsider</button>
 </div><Hr03RequestPanel user={user} scopeId={id(4)} language={view.lang}/></QueryClientProvider>;
}
window.hr03Fixture={snapshot:()=>({actor,scope:id(4),transportError:''})};createRoot(document.getElementById('root')).render(<App/>);
