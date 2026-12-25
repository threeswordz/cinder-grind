// Actual PaymentFinanceWorkspace with fail-closed synthetic API transport.
// No server, database, real identity, or financial posting.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {PaymentFinanceWorkspace} from '/src/finance/PaymentFinanceWorkspace.tsx';
import {setCsrfToken} from '/src/api/client.ts';
const id=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const company=id('1'),a=id('2'),b=id('3'),supplierId=id('4'),invoiceId=id('5'),maker=id('6'),csrf='synthetic-payment-r15';
const projects=[{id:a,projectCode:'SYN-A',projectName:'Alpha',isActive:true},{id:b,projectCode:'SYN-B',projectName:'Beta',isActive:true}];
const supplier={id:supplierId,supplierCode:'SYN-S',supplierName:'Supplier'};
const invoice={id:invoiceId,supplierId,supplierInvoiceNumber:'SYN-INV',supplierReference:'REF',currencyCode:'THB',totalAmount:'500.00'};
const invoice2={...invoice,id:id('7'),supplierInvoiceNumber:'SYN-INV-2',supplierReference:'REF-2'};
let splitSources=false;
const full=['finance.payment.view','finance.payment.create','finance.payment.edit','finance.payment.cancel'];
const root=createRoot(document.getElementById('root'));
let client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}}),mountId=0,actor='maker',permissions=full,mode='normal',transportError='',release=null,hideOptions=false,denyProjects=false;
const requests=[],paymentReads=[],commits=new Map(),correctionRequests=[],corrections=new Map(),headerRequests=[],allocationRequests=[],allocationCommands=new Map();
const cancellationRequests=[],cancellations=new Map();
const headerPin='a'.repeat(64),nextHeaderPin='b'.repeat(64);
let duplicateRecordedPayment=false;
const response=(data,status=200,detail='Synthetic denial')=>new Response(JSON.stringify(status===200?{data}:{code:'SYN_DENIED',detail}),{status,headers:{'content-type':'application/json','cache-control':'private, no-store'}});
const visibleRows=p=>[...commits.values()].filter(x=>x.actor===actor&&x.row.projectId===p).map(x=>x.row);
const has=p=>permissions.includes('finance.payment.'+p);
window.fetch=async(url,options={})=>{
 try{
  const path=new URL(String(url),location.href).pathname.replace('/api/v1',''),method=(options.method??'GET').toUpperCase();
  if(options.credentials!=='include')throw Error('Unexpected credentials');
  if(method==='GET'&&options.cache!=='no-store')throw Error('Unexpected read cache');
  if(path==='/finance/payment-projects'&&method==='GET')return has('view')&&!denyProjects?response(projects):response(null,403);
  if(!has('view')||denyProjects)return response(null,403);
  const route=path.match(/^\/finance\/projects\/([^/]+)\/(payment-options|payments|payment-runs|payments\/allocated-draft|payments\/split-allocated-draft)$/);
  if(route){
   const [,p,kind]=route;if(!projects.some(x=>x.id===p))return response(null,404);
   if(method==='GET'&&kind==='payment-options')return response({baseCurrencyCode:'THB',suppliers:hideOptions?[]:[supplier],customers:[],subcontractors:[],supplierInvoices:hideOptions?[]:splitSources?[invoice,invoice2]:[invoice],clientInvoices:[],certifications:[]});
   if(method==='GET'&&kind==='payments'){
    paymentReads.push(p);
    const rows=visibleRows(p);
    return response(duplicateRecordedPayment&&rows.length?[...rows,rows[0]]:rows);
   }
   if(method==='GET'&&kind==='payment-runs')return response({projectId:p,hasMore:false,runs:[]});
   if(method==='POST'&&(kind==='payments'||kind==='payments/allocated-draft'||kind==='payments/split-allocated-draft')){
    const body=JSON.parse(options.body),allocated=kind.endsWith('/allocated-draft'),split=kind.endsWith('/split-allocated-draft');
    requests.push({actor,projectId:p,kind,body});
    if(!has('create')||((allocated||split)&&!has('edit'))||new Headers(options.headers).get('X-CSRF-Token')!==csrf)return response(null,403);
    const expectedKeys=['direction','paymentDate','amount','paymentMethod','reference','supplierId','createKey',...(allocated?['targetType','targetId']:split?['allocations']:[])].sort();
    if(JSON.stringify(Object.keys(body).sort())!==JSON.stringify(expectedKeys)||body.direction!=='OUTBOUND'||body.supplierId!==supplierId||!/^\d{4}-\d{2}-\d{2}$/.test(body.paymentDate)||!/^\d+\.\d{2}$/.test(body.amount)||typeof body.createKey!=='string'||!body.createKey||(allocated&&(body.targetType!=='SUPPLIER_INVOICE'||body.targetId!==invoiceId)))throw Error('Unexpected create payload');
    if(split&&(!splitSources||body.amount!=='9.03'||JSON.stringify(body.allocations)!==JSON.stringify([
      {targetType:'SUPPLIER_INVOICE',targetId:invoiceId,amount:'4.01'},
      {targetType:'SUPPLIER_INVOICE',targetId:invoice2.id,amount:'5.02'},
    ])))throw Error('Unexpected split payload');
    const k=actor+':'+body.createKey,signature=JSON.stringify([p,kind,body]),old=commits.get(k);
    if(old&&old.signature!==signature)return response(null,409,'Different original command');
    if(mode==='deny'){mode='normal';return response(null,403,'Synthetic permission denied');}
    if(!old){
     if(hideOptions)return response(null,409,'Source unavailable');
     const pid=crypto.randomUUID(),row={id:pid,companyId:company,projectId:p,paymentNumber:'SYN-PAY-'+(commits.size+1),paymentDirection:body.direction,paymentDate:body.paymentDate,supplierId,customerId:null,subcontractorId:null,amount:body.amount,currencyCode:'THB',paymentMethod:body.paymentMethod,reference:body.reference,state:'DRAFT',approvalInstanceId:null,submittedAt:null,approvedAt:null,rejectedAt:null,rejectionReason:null,cancelledAt:null,cancellationReason:null,createdAt:'2026-12-04T00:00:00Z',updatedAt:'2026-12-04T00:00:00Z',project:projects.find(x=>x.id===p),supplier,customer:null,subcontractor:null,createdBy:{id:maker,displayName:'Synthetic maker'},submittedBy:null,approvedBy:null,rejectedBy:null,cancelledBy:null,supplierAllocations:allocated?[{id:crypto.randomUUID(),allocatedAmount:body.amount,createdAt:'2026-12-04T00:00:00Z',supplierInvoice:{...invoice,state:'APPROVED'}}]:split?body.allocations.map(a=>({id:crypto.randomUUID(),allocatedAmount:a.amount,createdAt:'2026-12-04T00:00:00Z',supplierInvoice:{...(a.targetId===invoiceId?invoice:invoice2),state:'APPROVED'}})):[],clientAllocations:[],subcontractAllocations:[],approvalInstance:null};
     commits.set(k,{actor,signature,row});
    }
    const row=commits.get(k).row,m=mode;mode='normal';
    if(m==='lost')return response(null,503,'Synthetic response lost after commit');
    if(m==='wrong')return response({...row,projectId:p===a?b:a});
    if(m==='hold')await new Promise(resolve=>{release=resolve;});
    return response(row);
   }
  }
  const correction=path.match(/^\/finance\/payments\/([^/]+)\/allocations\/([^/]+)\/replace$/);
  if(method==='POST'&&correction){
   const [,pid,allocationId]=correction,body=JSON.parse(options.body);
   correctionRequests.push({actor,paymentId:pid,allocationId,body});
   if(!has('edit')||new Headers(options.headers).get('X-CSRF-Token')!==csrf)return response(null,403);
   const row=[...commits.values()].find(x=>x.actor===actor&&x.row.id===pid)?.row;
   if(!row)return response(null,404);
   if(JSON.stringify(Object.keys(body).sort())!==JSON.stringify(['actionKey','amount','targetType'])||
      body.targetType!=='SUPPLIER_INVOICE'||typeof body.actionKey!=='string'||!body.actionKey||!/^[0-9]+\.\d{2}$/.test(body.amount))throw Error('Unexpected correction payload');
   const k=actor+':'+body.actionKey,signature=JSON.stringify([pid,allocationId,body]),prior=corrections.get(k);
   if(prior&&prior!==signature)return response(null,409,'Different original correction');
   const m=mode;mode='normal';
   if(m==='deny')return response(null,403,'Synthetic correction denied');
   if(!prior){
    const old=row.supplierAllocations.find(x=>x.id===allocationId);
    if(row.state!=='DRAFT'||!old)return response(null,409,'Original allocation changed');
    row.supplierAllocations=row.supplierAllocations.map(x=>x.id===allocationId?{...x,id:crypto.randomUUID(),allocatedAmount:body.amount}:x);
    corrections.set(k,signature);
   }
   if(m==='lost')return response(null,503,'Synthetic correction response lost after commit');
   if(m==='wrong')return response({...row,supplierAllocations:row.supplierAllocations.map(x=>({...x,allocatedAmount:'0.01'}))});
   if(m==='hold')await new Promise(resolve=>{release=resolve;});
   return response(row);
  }
  const allocation=path.match(/^\/finance\/payments\/([^/]+)\/allocations(?:\/([^/]+)\/remove)?$/);
  if(method==='POST'&&allocation){
   const [,pid,allocationId]=allocation,body=JSON.parse(options.body),kind=allocationId?'REMOVE':'ADD';
   allocationRequests.push({actor,paymentId:pid,allocationId:allocationId??null,kind,body});
   if(!has('edit')||new Headers(options.headers).get('X-CSRF-Token')!==csrf)return response(null,403);
   const row=[...commits.values()].find(x=>x.actor===actor&&x.row.id===pid)?.row;
   if(!row)return response(null,404);
   const expectedKeys=kind==='ADD'?['actionKey','amount','targetId','targetType']:['actionKey','targetType'];
   if(JSON.stringify(Object.keys(body).sort())!==JSON.stringify(expectedKeys)||body.targetType!=='SUPPLIER_INVOICE'||typeof body.actionKey!=='string'||!body.actionKey||(kind==='ADD'&&(body.targetId!==invoiceId||!/^[0-9]+\.\d{2}$/.test(body.amount))))throw Error('Unexpected allocation payload');
   const k=actor+':'+body.actionKey,signature=JSON.stringify([pid,allocationId??null,kind,body]),prior=allocationCommands.get(k);
   if(prior&&prior!==signature)return response(null,409,'Different original allocation');
   const m=mode;mode='normal';
   if(m==='deny')return response(null,403,'Synthetic allocation denied');
   if(!prior){
    if(row.state!=='DRAFT')return response(null,409,'Draft changed');
    if(kind==='REMOVE'){
     if(!row.supplierAllocations.some(x=>x.id===allocationId))return response(null,409,'Original allocation changed');
     row.supplierAllocations=row.supplierAllocations.filter(x=>x.id!==allocationId);
    }else{
     if(hideOptions||row.supplierAllocations.length||Number(body.amount)>Number(row.amount))return response(null,409,'Allocation unavailable');
     row.supplierAllocations=[{id:crypto.randomUUID(),allocatedAmount:body.amount,createdAt:'2026-12-08T00:00:00Z',supplierInvoice:{...invoice,state:'APPROVED'}}];
    }
    allocationCommands.set(k,signature);
   }
   if(m==='lost')return response(null,503,'Synthetic allocation response lost after commit');
   if(m==='wrong')return response({...row,supplierAllocations:kind==='ADD'?[]:[{id:allocationId,allocatedAmount:'1.00',supplierInvoice:{...invoice,state:'APPROVED'}}]});
   if(m==='hold')await new Promise(resolve=>{release=resolve;});
   return response(row);
  }
  const header=path.match(/^\/finance\/payments\/([^/]+)$/);
  if(method==='PATCH'&&header){
   const row=[...commits.values()].find(x=>x.actor===actor&&x.row.id===header[1])?.row,body=JSON.parse(options.body);
   headerRequests.push({paymentId:header[1],body});
   if(!has('edit')||new Headers(options.headers).get('X-CSRF-Token')!==csrf)return response(null,403);
   if(!row)return response(null,404);
   if(JSON.stringify(Object.keys(body).sort())!==JSON.stringify(['amount','expectedReviewPin','paymentDate','paymentMethod','reference']))throw Error('Unexpected draft header payload');
   if(!row.reviewPin||body.expectedReviewPin!==row.reviewPin)return response(null,409,'Synthetic stale draft header');
   if(row.state!=='DRAFT'||body.amount!==row.amount||body.paymentMethod!==row.paymentMethod)throw Error('Unexpected draft header mutation');
   row.reference=body.reference;row.paymentDate=body.paymentDate;row.reviewPin=nextHeaderPin;
   return response(row);
  }
  const cancellation=path.match(/^\/finance\/payments\/([^/]+)\/cancel$/);
  if(method==='POST'&&cancellation){
   const [,pid]=cancellation,body=JSON.parse(options.body);
   cancellationRequests.push({actor,paymentId:pid,body});
   if(!has('cancel')||new Headers(options.headers).get('X-CSRF-Token')!==csrf)return response(null,403);
   const row=[...commits.values()].find(x=>x.actor===actor&&x.row.id===pid)?.row;
   if(!row)return response(null,404);
   if(JSON.stringify(Object.keys(body).sort())!==JSON.stringify(['actionKey','expectedReviewPin','reason'])||
      typeof body.actionKey!=='string'||!body.actionKey||typeof body.reason!=='string'||!body.reason.trim())throw Error('Unexpected cancellation payload');
   const k=actor+':'+body.actionKey,signature=JSON.stringify([pid,body]),previous=cancellations.get(k);
   if(previous&&previous!==signature)return response(null,409,'Different original cancellation');
   if(!previous){
    if(row.state!=='APPROVED'||row.reviewPin!==body.expectedReviewPin)return response(null,409,'Payment changed');
    row.state='CANCELLED';row.cancelledAt='2026-12-10T10:00:00Z';row.reviewPin='d'.repeat(64);
    row.cancellationReason=body.reason.trim();cancellations.set(k,signature);
   }
   const m=mode;mode='normal';
   if(m==='lost')return response(null,503,'Synthetic cancellation response lost after commit');
   const {reviewPin,...receipt}=row;
   if(m==='wrong')return response({...receipt,cancellationReason:'Different cancellation'});
   return response(receipt);
  }
  if(method==='GET'&&path.startsWith('/finance/payments/')){
   const row=[...commits.values()].find(x=>x.actor===actor&&x.row.id===path.split('/').at(-1))?.row;
   return row?response(row):response(null,404);
  }
  throw Error('Unexpected transport '+method+' '+path);
 }catch(e){transportError=String(e);return response(null,500);}
};
function mount(kind='maker',newIdentity=false){
 if(newIdentity){client.clear();client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});actor='other';}
 permissions=kind==='none'?[]:kind==='viewer'?full.slice(0,1):kind==='noedit'?full.slice(0,2):full;
 setCsrfToken(csrf);
 root.render(<QueryClientProvider client={client}><PaymentFinanceWorkspace key={++mountId} permissions={permissions}/></QueryClientProvider>);
}
const norm=v=>(v??'').replace(/\s+/g,' ').trim();
const byLabel=label=>[...document.querySelectorAll('[role=combobox]')].filter(n=>(n.getAttribute('aria-labelledby')??'').split(' ').some(i=>norm(document.getElementById(i)?.textContent)===label));
const buttons=label=>[...document.querySelectorAll('#root button')].filter(n=>norm(n.textContent)===label);
const fields=label=>[...document.querySelectorAll('#root input:not([aria-hidden=true]), #root textarea:not([aria-hidden=true])')].filter(n=>[...(n.labels??[])].some(l=>norm(l.textContent)===label));
function locationOf(kind,label,index=0){
 let el=kind==='button'?buttons(label)[index]:kind==='select'?byLabel(label)[index]:kind==='field'?fields(label)[index]:null;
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
window.__financeRun={mount,activeLabel:'',activeIndex:0,locationOf,text:()=>norm(document.getElementById('root').textContent),
 buttonCount:label=>buttons(label).length,buttonEnabled:label=>buttons(label).some(n=>!n.disabled&&n.getAttribute('aria-disabled')!=='true'),selectText:(label,i=0)=>norm(byLabel(label)[i]?.textContent),fieldValue:(label,i=0)=>fields(label)[i]?.value,
 state:()=>structuredClone({requests,paymentReads,headerRequests,correctionRequests,correctionCount:corrections.size,allocationRequests,allocationCommandCount:allocationCommands.size,cancellationRequests,cancellationCount:cancellations.size,commits:[...commits.values()].map(x=>({actor:x.actor,id:x.row.id,projectId:x.row.projectId,amount:x.row.amount,allocations:x.row.supplierAllocations.length})),transportError,pending:!!release}),
 setHeaderPin:(pid,which)=>{const row=[...commits.values()].find(x=>x.actor===actor&&x.row.id===pid)?.row;if(!row)throw Error('Missing synthetic payment');row.reviewPin=which==='first'?headerPin:nextHeaderPin;},
 approveForCancellation:pid=>{const row=[...commits.values()].find(x=>x.actor===actor&&x.row.id===pid)?.row;if(!row)throw Error('Missing synthetic payment');row.reviewPin='c'.repeat(64);row.state='APPROVED';row.approvedAt='2026-12-10T09:00:00Z';},
 splitSources:v=>{splitSources=v;},duplicateRecordedPayment:v=>{duplicateRecordedPayment=v;},mode:v=>{mode=v;},hideOptions:v=>{hideOptions=v;},denyProjects:v=>{denyProjects=v;},release:()=>{const fn=release;release=null;fn?.();},
 diagnostics:()=>({actor,permissions,transportError,text:norm(document.getElementById('root').textContent).slice(-3500),queries:client.getQueryCache().getAll().map(q=>({key:q.queryKey,status:q.state.status,fetch:q.state.fetchStatus}))})};
mount();
