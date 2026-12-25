// Synthetic transport for the held HR leave balance. Balances come from the actual server rule.
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {Hr03RequestPanel} from '/src/hr/Hr03RequestPanel.tsx';
import {setCsrfToken} from '/src/api/client.ts';
import {reviewLeaveYear} from '/@fs__REVIEW__';
const id=n=>n.toString(16).padStart(8,'0')+'-0000-4000-8000-'+n.toString(16).padStart(12,'0');
let mode='normal',approved=false;
const reads=[],decisions=[];
setCsrfToken('synthetic-csrf-token');
const day=(workDate,leaveType,portion='FULL_DAY')=>({workDate,leaveType,portion});
const leave=year=>{
 const days=[day('2026-08-03','PERSONAL','HALF_AM'),...(approved?[day('2026-08-04','PERSONAL')]:[])];
 if(mode==='excess')days.push(...['10','11','12','13'].map(d=>day('2026-08-'+d,'PERSONAL')));
 if(mode==='held')days.push(day('2026-08-20','OTHER'));
 return {employeeId:mode==='wrong'?id(99):id(2),employeeCode:'HR-1',employeeName:'Synthetic worker',
  ...reviewLeaveYear({startDates:['2025-07-01'],endDate:null,year,approved:days}),pendingRequests:approved?0:1,approvedAdjustmentsIncluded:false,payrollEffect:false};
};
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
let actor='hr';
window.fetch=async(input,init)=>{
 const url=new URL(String(input),location.href);
 if(url.pathname.endsWith('/leave-year')){
  const year=Number(url.searchParams.get('year'));reads.push({actor,year});
  return mode==='revoked'?json({code:'HR_REQUEST_NOT_FOUND'},404):json({data:leave(year)});
 }
 if(url.pathname.endsWith('/decisions')){
  const body=JSON.parse(init.body);decisions.push(body);approved=true;
  return json({data:{revisionId:id(5),approvalInstanceId:id(7),recordedAction:body.action}},201);
 }
 return json({data:{employeeId:id(2),employeeCode:'HR-1',employeeName:'Synthetic worker',kind:actor==='overtime'?'OVERTIME':'LEAVE',canMake:actor==='store',nextCursor:null,nextBeforeVersion:null,
  items:actor==='overtime'?[]:[{revisionId:id(5),requestId:id(6),version:1,current:true,operation:'REQUEST',resubmittedFromRevisionId:null,leaveType:'PERSONAL',reason:'Synthetic',state:approved?'APPROVED':'SUBMITTED',step:2,
   canReview:actor==='hr'&&!approved,canResubmit:false,canAmend:false,effectiveApproved:null,days:[{workDate:'2026-08-04',leavePortion:'FULL_DAY',requestedOvertimeMinutes:null,actualOvertimeMinutes:null}],decisions:[]}]}});
};
const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
const review='hr.request.synthetic.review';
const permissions={hr:[review,'hr.employment.view'],overtime:[review,'hr.employment.view'],foreman:[review],store:['hr.request.synthetic.make','hr.employment.view']};
function App(){
 const [view,setView]=useState({lang:'en',actor});
 window.leaveFixture={mode:m=>{mode=m;},language:lang=>setView(v=>({...v,lang})),actor:a=>{actor=a;setView(v=>({...v,actor:a}));},state:()=>({reads,decisions})};
 const user={id:id(10+Object.keys(permissions).indexOf(view.actor)),companyId:id(3),email:'fixture@example.invalid',displayName:view.actor,roleCodes:[view.actor],permissions:permissions[view.actor]};
 return <QueryClientProvider client={client}><Hr03RequestPanel user={user} scopeId={id(4)} language={view.lang}/></QueryClientProvider>;
}
createRoot(document.getElementById('root')).render(<App/>);
