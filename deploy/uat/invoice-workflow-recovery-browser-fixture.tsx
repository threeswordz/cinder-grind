// Actual supplier/client Finance workspaces with an owned fail-closed synthetic API.
// No real financial transaction, database, permissions or business acceptance.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {FinanceWorkspace} from '/src/finance/FinanceWorkspace.tsx';
import {ClientFinanceWorkspace} from '/src/finance/ClientFinanceWorkspace.tsx';
import {setCsrfToken} from '/src/api/client.ts';
const root=createRoot(document.getElementById('root'));
const projects=[{id:'project-a',projectCode:'SYN-A',projectName:'Alpha',isActive:true},{id:'project-b',projectCode:'SYN-B',projectName:'Beta',isActive:true}];
const supplier={id:'supplier',supplierCode:'SYN-S',supplierName:'Supplier'},customer={id:'customer',customerCode:'SYN-C',customerName:'Customer'};
const workflow={id:'workflow',workflowCode:'SYN-WF',workflowName:'Synthetic workflow'},actor={id:'maker',displayName:'Synthetic maker'},checker={id:'checker',displayName:'Synthetic checker'},csrf='synthetic-invoice';
const ts='2026-12-10T00:00:00Z',pin='a'.repeat(64);
let client,kind='supplier',action='submit',row,requests=[],commits=0,mode='normal',transportError='',release=null,permissions=[],mountId=0,original=null,projectReads=0;
const response=(data,status=200,detail='Synthetic denial')=>new Response(JSON.stringify(status===200?{data}:{code:'SYN_DENIED',detail}),{status,headers:{'content-type':'application/json','cache-control':'private, no-store'}});
const has=a=>permissions.includes('finance.'+kind+'_invoice.'+a);
function approval(state){return {id:'approval',approvalState:state,currentStepNo:state==='SUBMITTED'?1:null,startedAt:ts,completedAt:state==='SUBMITTED'?null:ts,workflow,actions:[]};}
function advance(state,p){row.state=state;row.reviewPin=p.repeat(64);row.approvalInstanceId='approval';row.approvalInstance=approval(state);row.submittedAt=ts;row.submittedBy=actor;if(state==='APPROVED'){row.approvedAt=ts;row.approvedBy=checker;}if(state==='REJECTED'){row.rejectedAt=ts;row.rejectedBy=checker;}}
function start(k,a){
 kind=k;action=a;client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});requests=[];commits=0;mode='normal';transportError='';release=null;original=null;projectReads=0;
 row={id:kind+'-invoice',companyId:'company',projectId:'project-a',project:projects[0],currencyCode:'THB',totalAmount:'100.00',state:'DRAFT',reviewPin:pin,approvalInstanceId:null,approvalInstance:null,invoiceDate:ts,dueDate:null,createdAt:ts,updatedAt:ts,createdBy:actor,submittedAt:null,submittedBy:null,approvedAt:null,approvedBy:null,rejectedAt:null,rejectedBy:null,rejectionReason:null,_count:{items:1},...(kind==='supplier'?{supplierId:supplier.id,supplier,supplierInvoiceNumber:'SYN-SI',supplierReference:'SYN-REF'}:{customerId:customer.id,customer,clientInvoiceNumber:'SYN-CI'}),items:[{id:'line',companyId:'company',projectId:'project-a',lineNo:1,description:'Synthetic line',amount:'100.00',...(kind==='supplier'?{supplierInvoiceId:kind+'-invoice',purchaseOrderLineId:null,goodsReceiptItemId:null,wbsId:null,costCodeId:null,wbs:null,costCode:null,purchaseOrderLine:null,goodsReceiptItem:null}:{clientInvoiceId:kind+'-invoice'})}]};
 if(action!=='submit'&&action!=='create')advance('SUBMITTED','a');
 remount(true);
}
function remount(authorized){permissions=['view','edit',...(authorized?[action]:[])].map(a=>'finance.'+kind+'_invoice.'+a);setCsrfToken(csrf);const id=++mountId;root.render(<QueryClientProvider client={client}><div data-mount-id={id} data-authorized={String(authorized)}>{kind==='supplier'?<FinanceWorkspace key={id} permissions={permissions}/>:<ClientFinanceWorkspace key={id} companyId="company" userId={actor.id} permissions={permissions}/>}</div></QueryClientProvider>);}
const options=()=>kind==='supplier'?{baseCurrencyCode:'THB',suppliers:[supplier],wbs:[],costCodes:[],purchaseOrderLines:[],goodsReceiptItems:[]}:{baseCurrencyCode:'THB',customers:[customer]};
window.fetch=async(url,opts={})=>{
 try{
  const requestUrl=new URL(String(url),location.href);
  const path=requestUrl.pathname.replace('/api/v1',''),method=(opts.method??'GET').toUpperCase(),base='/finance/'+kind+'-invoices/';
  if(opts.credentials!=='include')throw Error('Unexpected credentials');
  if(!has('view'))return response(null,403);
  if(method==='GET'){
   if(opts.cache!=='no-store')throw Error('Finance read must bypass HTTP cache: '+path);
   if(path===(kind==='supplier'?'/finance/projects':'/finance/client-invoice-projects')){projectReads++;return response(projects);}
   if(path==='/finance/'+kind+'-invoice-workflow-options')return has('submit')?response([workflow]):response(null,403);
   if(kind==='client'&&path==='/finance/projects/project-a/client-invoice-creation-receipt'){
    if(!has('create'))return response(null,403);
    if(requestUrl.searchParams.get('createKey')!==row.createKey)throw Error('Original creation receipt key changed');
    const result=mode;mode='normal';
    if(result==='missing')return response(null);
    if(result==='wrong')return response({...row,createKey:'different-request'});
    return response(row);
   }
   for(const p of projects){
    if(path==='/finance/projects/'+p.id+'/'+kind+'-invoice-options')return response(options());
    if(path==='/finance/projects/'+p.id+'/'+kind+'-invoices')return response(p.id===row.projectId?[row]:[]);
   }
   if(path===base+row.id)return response(row);
   if(kind==='supplier'&&path===base+row.id+'/options')return response(options());
  }
  if(method==='POST'&&kind==='client'&&action==='create'&&path==='/finance/projects/project-a/client-invoices'){
   const body=JSON.parse(opts.body);
   requests.push({kind,action,body});
   if(!has('create')||new Headers(opts.headers).get('X-CSRF-Token')!==csrf)return response(null,403);
   if(!body.createKey||body.customerId!==customer.id||!/^\d{4}-\d{2}-\d{2}$/.test(body.invoiceDate)||body.dueDate!==null||
      JSON.stringify(body.lines)!==JSON.stringify([{description:'New client draft',amount:'37.25'}]))throw Error('Unexpected original create command');
   const signature=JSON.stringify(body);
   if(original!==null&&signature!==original)return response(null,409,'Original command changed');
   if(original===null){
    original=signature;commits++;
    const id='created-invoice';
    row={...row,id,createKey:body.createKey,clientInvoiceNumber:'SYN-NEW',totalAmount:'37.25',items:[{...row.items[0],clientInvoiceId:id,...body.lines[0]}]};
   }
   const result=mode;mode='normal';
   if(result==='lost')return response(null,503,'Synthetic invoice creation response lost after commit');
   if(result==='wrong')return response({...row,createKey:'different-request'});
   if(result==='hold')await new Promise(resolve=>{release=resolve;});
   return response(row);
  }
  if(method==='POST'&&path===base+row.id+'/'+action){
   const body=JSON.parse(opts.body);
   requests.push({kind,action,body});
   if(!has(action)||new Headers(opts.headers).get('X-CSRF-Token')!==csrf)return response(null,403);
   const keys=['actionKey','expectedReviewPin',action==='submit'?'workflowCode':'comment'].sort();
   if(JSON.stringify(Object.keys(body).sort())!==JSON.stringify(keys)||!body.actionKey||body.expectedReviewPin!==pin||(action==='submit'?body.workflowCode!==workflow.workflowCode:body.comment!==null))throw Error('Unexpected original invoice command');
   const signature=JSON.stringify(body);
   if(original!==null&&signature!==original)return response(null,409,'Original command changed');
   if(original===null){original=signature;commits++;advance(action==='submit'?'SUBMITTED':action==='approve'?'APPROVED':'REJECTED','b');}
   const m=mode;mode='normal';
   if(m==='lost')return response(null,503,'Synthetic invoice response lost after commit');
   if(m==='wrong')return response({...row,approvalInstanceId:'wrong'});
   if(m==='hold')await new Promise(resolve=>{release=resolve;});
   return response(row);
  }
  throw Error('Unexpected transport '+method+' '+path);
 }catch(e){transportError=String(e);return response(null,500,transportError);}
};
const norm=v=>(v??'').replace(/\s+/g,' ').trim();
const byLabel=label=>[...document.querySelectorAll('[role=combobox]')].filter(n=>(n.getAttribute('aria-labelledby')??'').split(' ').some(i=>norm(document.getElementById(i)?.textContent)===label));
const buttons=label=>[...document.querySelectorAll('#root button')].filter(n=>norm(n.textContent)===label);
const currentMount=()=>document.querySelector('#root [data-mount-id]')?.getAttribute('data-mount-id')===String(mountId);
function inputControl(label,index=0){
 if(!currentMount()||kind!=='client'||action!=='create')return null;
 // The retained invoice detail uses the same line description label.
 // Only resolve controls in the visible creation card on the current mount.
 const heading=[...document.querySelectorAll('#root h6')].find(n=>norm(n.textContent)==='Create Draft Client Invoice');
 const card=heading?.closest('.MuiCard-root');
 if(!card)return null;
 const controls=[...card.querySelectorAll('label')].filter(n=>norm(n.textContent)===label)
  .map(n=>n.control).filter(n=>n instanceof HTMLInputElement||n instanceof HTMLTextAreaElement);
 return [...new Set(controls)].filter(n=>n.getClientRects().length&&getComputedStyle(n).visibility==='visible')[index]??null;
}
function clickableInputPoint(el){
 const r=el.getBoundingClientRect(),left=Math.max(0,r.left),right=Math.min(innerWidth,r.right),
  top=Math.max(0,r.top),bottom=Math.min(innerHeight,r.bottom);
 if(right<=left||bottom<=top)return null;
 for(const [fx,fy] of [[.5,.5],[.25,.5],[.75,.5],[.5,.25],[.5,.75],[.25,.25],[.75,.75],[.25,.75],[.75,.25]]){
  const x=left+(right-left)*fx,y=top+(bottom-top)*fy,hit=document.elementFromPoint(x,y);
  if(hit&&(hit===el||el.contains(hit)))return {x,y};
 }
 return null;
}
function locationOf(kind,label,index=0){
 if(!currentMount())return null;
 let el=kind==='button'?buttons(label)[index]:kind==='select'?byLabel(label)[index]:kind==='input'?inputControl(label,index):null;
 if(kind==='option'){const box=byLabel(window.__financeRun.activeLabel)[window.__financeRun.activeIndex],menu=box?.getAttribute('aria-expanded')==='true'?document.getElementById(box.getAttribute('aria-controls')):null;el=[...(menu?.querySelectorAll('[role=option]')??[])].find(n=>norm(n.textContent)===label);}
 if(!el||el.disabled||el.getAttribute('aria-disabled')==='true'||el.closest('.Mui-disabled'))return null;
 // The MUI portal can move an otherwise hit-testable option between a
 // trusted pointer press and release while the menu is entering.
 if(kind==='option'){
  for(let ancestor=el;ancestor&&ancestor!==document.body;ancestor=ancestor.parentElement){
   if(ancestor.getAnimations().some(animation=>animation.pending||animation.playState==='running'))return null;
  }
 }
 el.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
 if(kind==='input')return clickableInputPoint(el);
 const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,top=document.elementFromPoint(x,y);return r.width&&r.height&&top&&(top===el||el.contains(top))?{x,y}:null;
}
window.__financeRun={start,remount,renderedAuthority:()=>document.querySelector('[data-authorized]')?.getAttribute('data-authorized')==='true',activeLabel:'',activeIndex:0,locationOf,inputFocused:(label,index=0)=>{const el=inputControl(label,index);return !!el&&document.activeElement===el;},inputValue:(label,index=0)=>inputControl(label,index)?.value??null,text:()=>norm(document.getElementById('root').textContent),buttonCount:label=>buttons(label).length,buttonEnabled:label=>buttons(label).some(n=>!n.disabled&&n.getAttribute('aria-disabled')!=='true'),selectText:(label,i=0)=>norm(byLabel(label)[i]?.textContent),state:()=>structuredClone({requests,commits,projectReads,transportError,pending:!!release}),mode:v=>{mode=v;},advance:()=>advance('APPROVED','c'),release:()=>{const fn=release;release=null;fn?.();},diagnostics:()=>({kind,action,mountId,renderedMount:currentMount(),transportError,text:norm(document.getElementById('root').textContent).slice(-3500),queries:client.getQueryCache().getAll().map(q=>({key:q.queryKey,status:q.state.status,fetch:q.state.fetchStatus}))})};
start('supplier','submit');
