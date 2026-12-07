// Actual PaymentRunHistoryPanel in an isolated synthetic browser transport.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider,onlineManager} from '@tanstack/react-query';
import {PaymentRunHistoryPanel} from '/src/finance/PaymentRunHistoryPanel.tsx';
import {ReceiptEvidencePanel,SupplierEvidencePanel} from '/src/finance/SupplierEvidencePanel.tsx';
import {CustomerReceiptRegister} from '/src/finance/CustomerReceiptRegister.tsx';
import {DocumentTargetPanel} from '/src/documents/DocumentTargetPanel.tsx';
import {RetentionFinanceWorkspace} from '/src/finance/RetentionFinanceWorkspace.tsx';
import {HrAttendanceAllocationsPanel} from '/src/hr/HrAttendanceAllocationsPanel.tsx';
const id=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const projectA=id('1'),projectB=id('2'),group=id('3'),paymentA=id('4'),paymentB=id('5');
const hrCompanyA=id('c'),hrCompanyB=id('d'),hrSource=id('e'),hrTarget=id('f'),hrAllocation=id('a'),hrActor=id('b');
const hrCompanies=[{id:hrCompanyA,companyCode:'HR-A',companyName:'Sending company',categories:[],permissions:['hr.employment.view']},{id:hrCompanyB,companyCode:'HR-B',companyName:'Receiving company',categories:[],permissions:['hr.employment.view']}];
let paged=false;
const pageId=n=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
let mode='normal',release=null,client=null,mountId=0,reads=0,writes=0,transportError='',opened=[],balanceRefreshes=0;
const root=createRoot(document.getElementById('root'));
const response=(data,status=200)=>new Response(JSON.stringify(status===200?{data}:{code:'SYN_DENIED'}),{status,headers:{'content-type':'application/json','cache-control':'private, no-store'}});
window.fetch=async(url,options={})=>{
 try{
  const parsed=new URL(String(url),location.href);
  const path=parsed.pathname.replace('/api/v1','');
  if((options.method??'GET').toUpperCase()!=='GET'){writes++;throw Error('Unexpected mutation');}
  if(options.credentials!=='include'||options.cache!=='no-store')throw Error('Unexpected transport for '+path+'; cache='+String(options.cache));
  const invoice=id('6'),prefix='/finance/projects/'+projectA;
  const documents='/documents/projects/'+projectA+'/targets/PAYMENT/';
  if(path==='/hr/companies/'+hrCompanyA+'/attendance-allocation-projects'||path==='/hr/companies/'+hrCompanyB+'/attendance-allocation-projects'){
   reads++;
   const source=path.includes(hrCompanyA);
   return response({items:[{id:source?hrSource:hrTarget,projectCode:source?'HR-SOURCE':'HR-TARGET',projectName:source?'Sending site':'Receiving site',isActive:true}],nextAfter:null});
  }
  if(path==='/hr/companies/'+hrCompanyA+'/projects/'+hrSource+'/attendance-allocations'){
   reads++;
   if(parsed.searchParams.get('targetCompanyId')!==hrCompanyB||parsed.searchParams.get('targetProjectId')!==hrTarget)throw Error('Unexpected HR allocation scope');
   const m=mode;mode='normal';
   if(m==='allocation-deny')return response(null,403);
   if(m==='allocation-hold')await new Promise(resolve=>{release=resolve;});
   return response({items:[{id:hrAllocation,sourceCompanyId:hrCompanyA,sourceProjectId:hrSource,targetCompanyId:hrCompanyB,targetProjectId:m==='allocation-mismatch'?hrSource:hrTarget,validFrom:'2026-12-01',validThrough:'2026-12-31',revokedAt:null}],nextAfter:null});
  }
  if(path==='/finance/retention-projects')return response([{id:projectA,projectCode:'RET-A',projectName:'Retention A',isActive:true},{id:projectB,projectCode:'RET-B',projectName:'Retention B',isActive:true}]);
  if(path==='/finance/projects/'+projectA+'/retention'||path==='/finance/projects/'+projectB+'/retention'){
   reads++;const m=mode;mode='normal';
   if(m==='deny')return response(null,403);
   if(m==='hold')await new Promise(resolve=>{release=resolve;});
   return response(path.includes(projectB)?[]:[{id:id('b'),certificationNumber:'SYN-RET-A',agreement:{agreementNumber:'SYN-AGR',subcontractor:{subcontractorCode:'SYN-SUB',subcontractorName:'Synthetic subcontractor'}},financeState:'ACTIVE',currencyCode:'THB',baseCurrencyCode:'THB',retainedAmount:'90071992547409.93',retentionBalance:'90071992547409.93',retentionLedgerEntries:[],reversalReason:null}]);
  }
  if(path===documents+paymentA+'/'+id('7')+'/download')return response(null,403);
  if(path===documents+paymentA||path===documents+paymentB){
   reads++;const m=mode;mode='normal';
   if(m==='deny')return response(null,403);
   if(m==='hold')await new Promise(resolve=>{release=resolve;});
   return response(path===documents+paymentA?[{id:id('7'),fileName:'SYN-PAYMENT-PROOF.pdf',mimeType:'application/pdf',
    fileSizeBytes:1024,isActive:true,documentType:{documentTypeName:'Receipt evidence'}}]:[]);
  }
  if(path===prefix+'/unapplied-customer-receipts'){
   reads++;const m=mode;mode='normal';
   if(m==='deny')return response(null,403);
   const fromDate=parsed.searchParams.get('fromDate'),toDate=parsed.searchParams.get('toDate');
   if(fromDate!=='2026-12-01'||toDate!=='2026-12-07')throw Error('Unexpected receipt period');
   return response({projectId:m==='malformed'?projectB:projectA,fromDate,toDate,currencyCode:'THB',items:[{
    id:paymentA,paymentNumber:'RECEIPT-UNA-1',paymentDate:'2026-12-07',customer:{customerCode:'C01',customerName:'Example Customer'},
    receiptAmount:'90071992547409.93',allocatedAmount:'1.02',unappliedAmount:'90071992547408.91',
   }]});
  }
  if(path===prefix+'/client-invoices/'+invoice+'/receipt-evidence'||path===prefix+'/supplier-invoices/'+invoice+'/payment-evidence'){
   reads++;const m=mode;mode='normal';
   if(m==='deny')return response(null,403);
   const changed=m==='balance-drift',approved=changed?'5.00':'4.00';
   return response({invoiceId:invoice,projectId:projectA,currencyCode:'THB',invoiceAmount:'10.00',approvedAllocated:approved,pendingAllocated:'2.00',outstandingAmount:changed?'5.00':'6.00',unreservedAmount:changed?'3.00':'4.00',bankSettlementVerified:false,rows:[
    {allocationId:id('7'),paymentId:paymentA,paymentNumber:'EVIDENCE-APPROVED',state:'APPROVED',allocatedAmount:approved},
    {allocationId:id('8'),paymentId:paymentB,paymentNumber:'EVIDENCE-PENDING',state:'SUBMITTED',allocatedAmount:'2.00'},
    {allocationId:id('9'),paymentId:id('a'),paymentNumber:'EVIDENCE-HISTORICAL',state:'CANCELLED',allocatedAmount:'1.00'}]});
  }
  if(path!=='/finance/projects/'+projectA+'/payment-runs'&&path!=='/finance/projects/'+projectB+'/payment-runs')throw Error('Unexpected route '+path);
  reads++;
  const p=path.includes(projectA)?projectA:projectB,m=mode;mode='normal';
  if(m==='deny')return response(null,403);
  if(m==='hold')await new Promise(resolve=>{release=resolve;});
  if(p===projectB)return response({projectId:projectB,hasMore:false,runs:[]});
  if(paged){
   const after=parsed.searchParams.get('after');
   if(after!==null&&after!==pageId(20))throw Error('Unexpected pagination cursor');
   const ids=after===null?Array.from({length:20},(_,i)=>i+1):[21];
   return response({projectId:projectA,hasMore:after===null,runs:ids.map(n=>({id:pageId(n),submittedAt:'2026-12-03T12:00:00.000Z',workflowCode:'PAY-'+n,members:[{paymentId:pageId(n+100),paymentNumber:'SYN-PAGED-'+n,amount:'1.01',currencyCode:'THB',state:'SUBMITTED'}]}))});
  }
  const data={projectId:m==='malformed'?projectB:projectA,hasMore:false,runs:[{id:group,submittedAt:'2026-12-03T12:00:00.000Z',workflowCode:'PAY',members:[
   {paymentId:paymentA,paymentNumber:'SYN-PAY-A',amount:'90071992547409.93',currencyCode:'THB',state:'APPROVED'},
   {paymentId:paymentB,paymentNumber:'SYN-PAY-B',amount:'1.20',currencyCode:'THB',state:'SUBMITTED'}]}]};
  return response(data);
 }catch(e){transportError=String(e);return response(null,500);}
};
function mount(which){
 paged=which==='PAGED';
 client?.clear();client=new QueryClient({defaultOptions:{queries:{retry:false}}});
 const evidenceProps={projectId:projectA,invoiceId:id('6'),balance:{id:id('6'),currencyCode:'THB',totalAmount:'10',allocatedAmount:'4.0',outstandingAmount:'6'},onRefreshBalance:async()=>{balanceRefreshes++;}};
 const documents=which==='DOCUMENTS_A'||which==='DOCUMENTS_B';
 root.render(<QueryClientProvider key={++mountId} client={client}>{documents
  ? <DocumentTargetPanel projectId={projectA} fixedTarget={{entityType:'PAYMENT',id:which==='DOCUMENTS_A'?paymentA:paymentB,title:'Payment documents'}} canUpload={false} canArchive={false}/>
  : which==='HR_ALLOCATION'||which==='HR_ALLOCATION_DENIED'?<HrAttendanceAllocationsPanel user={{id:hrActor,companyId:hrCompanyA,email:'hr-synthetic@example.invalid',displayName:'Synthetic HR',roleCodes:[],permissions:which==='HR_ALLOCATION'?['hr.attendance.allocation.manage']:[]}} sourceCompanyId={hrCompanyA} companies={hrCompanies} language="en"/>:which==='RETENTION'||which==='RETENTION_DENIED'?<RetentionFinanceWorkspace permissions={which==='RETENTION'?['finance.retention.view']:[]}/>:which==='REGISTER'?<CustomerReceiptRegister projectId={projectA} onOpenSource={target=>opened.push(target)}/>:which==='RECEIPT'?<ReceiptEvidencePanel {...evidenceProps}/>:which==='SUPPLIER'?<SupplierEvidencePanel {...evidenceProps}/>:<PaymentRunHistoryPanel projectId={which==='B'?projectB:projectA} busy={false} onReview={id=>opened.push(id)}/>}</QueryClientProvider>);
}
const norm=v=>(v??'').replace(/\s+/g,' ').trim();
const byLabel=label=>[...document.querySelectorAll('[role=combobox]')].filter(n=>(n.getAttribute('aria-labelledby')??'').split(' ').some(i=>norm(document.getElementById(i)?.textContent)===label));
const buttons=label=>[...document.querySelectorAll('#root button')].filter(n=>norm(n.textContent)===label);
const fields=label=>[...document.querySelectorAll('#root input')].filter(input=>[...input.labels].some(n=>norm(n.textContent)===label));
function locationOf(kind,label,index=0){
 let el;
 if(kind==='button')el=buttons(label)[index];
 if(kind==='field')el=fields(label)[index];
 if(kind==='select')el=byLabel(label)[index];
 if(kind==='option'){const box=byLabel(window.__financeRun.activeLabel)[window.__financeRun.activeIndex],menu=box?.getAttribute('aria-expanded')==='true'?document.getElementById(box.getAttribute('aria-controls')):null;el=[...(menu?.querySelectorAll('[role=option]')??[])].find(n=>norm(n.textContent)===label);}
 if(!el||el.disabled||el.getAttribute('aria-disabled')==='true'||el.closest('.Mui-disabled'))return null;
 // The MUI portal can move an otherwise hit-testable option between a
 // trusted pointer press and release while the menu is entering.
 if(kind==='option'){
  for(let ancestor=el;ancestor&&ancestor!==document.body;ancestor=ancestor.parentElement){
   if(ancestor.getAnimations().some(animation=>animation.pending||animation.playState==='running'))return null;
  }
 }
 el.scrollIntoView({block:'center',inline:'center'});const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,top=document.elementFromPoint(x,y);
 return r.width&&r.height&&top&&(top===el||el.contains(top))?{x,y}:null;
}
window.__financeRun={mount,activeLabel:'',activeIndex:0,locationOf,
 text:()=>norm(document.getElementById('root').textContent),
 buttonCount:label=>buttons(label).length,
 selectText:(label,index=0)=>norm(byLabel(label)[index]?.textContent),
 setField:(label,value,index=0)=>{
  const input=fields(label)[index];
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
  input.dispatchEvent(new Event('input',{bubbles:true}));
 },
 state:()=>structuredClone({reads,writes,transportError,opened,pending:!!release,balanceRefreshes}),
 online:v=>onlineManager.setOnline(v),
 mode:v=>{mode=v;},release:()=>{const fn=release;release=null;fn?.();},
 diagnostics:()=>({transportError,text:norm(document.getElementById('root').textContent).slice(-3500),queries:client?.getQueryCache().getAll().map(q=>({key:q.queryKey,status:q.state.status,fetch:q.state.fetchStatus}))})};
mount('A');
