// Focused ACC08 synthetic browser transport; no operational API or posting.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {Acc01SyntheticPanel} from '/src/accounting/Acc01SyntheticPanel.tsx';
import {setCsrfToken} from '/src/api/client.ts';
const id=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const company=id('1'),foreign=id('2'),scope=id('3'),debit=id('5'),credit=id('6'),period=id('7');
const startDate='2026-11-01',endDate='2026-11-30',rootPath='/accounting/synthetic-scopes/'+scope;
const accounts=[{id:debit,companyId:company,code:'SYN-DEBIT',name:'Synthetic debit',accountType:'ASSET',isActive:true},{id:credit,companyId:company,code:'SYN-CREDIT',name:'Synthetic credit',accountType:'EQUITY',isActive:true}];
const report={periodId:period,startDate,endDate,locked:false,syntheticOnly:true,basis:'PERIOD_MOVEMENTS_ONLY',currencyCode:'THB',journalCount:1,rows:accounts.map((a,i)=>({accountId:a.id,accountCode:a.code,accountName:a.name,accountType:a.accountType,debit:i?'0.00':'11.02',credit:i?'11.02':'0.00',net:i?'-11.02':'11.02'})),totalDebit:'11.02',totalCredit:'11.02',balanced:true};
const sealedJournal={id:id('8'),sourceEventKey:'SYNTHETIC:'+id('9'),postingDate:'2026-11-12',reversesJournalId:null,draftRevisionId:null};
const fingerprint='a'.repeat(64),syntheticCsrf='synthetic-close-fixture';
let actor='viewer',mode='normal',reportReads=0,writes=0,transportError='',release=null,client=null,mountId=0,denyMaster=false;
let journalMismatch=false,closeMode='normal',closeReads=0,closedAt=null,lockCommits=0,pnlMode='normal',pnlReads=0;
const lockBodies=[];
const periodRow=()=>({id:period,companyId:company,startDate,endDate,closedAt});
let withProfitLoss=false;
const pnlRevenue={accountId:id('a'),accountCode:'SYN-REVENUE',accountName:'Synthetic revenue',accountType:'REVENUE',debit:'0.00',credit:'90.05',net:'-90.05'};
const pnlExpense={accountId:id('b'),accountCode:'SYN-EXPENSE',accountName:'Synthetic expense',accountType:'EXPENSE',debit:'31.02',credit:'0.00',net:'31.02'};
const currentReport=()=>withProfitLoss?{...report,locked:closedAt!==null,totalDebit:'132.09',totalCredit:'132.09',
 rows:[{...report.rows[0],debit:'101.07',net:'101.07'},{...report.rows[1],credit:'42.04',net:'-42.04'},pnlRevenue,pnlExpense]}
 :({...report,locked:closedAt!==null});
const observation=()=>({periodId:period,evidenceFingerprint:fingerprint,syntheticOnly:true,locked:closedAt!==null,latestDraftCount:0,latestUnpostedDraftCount:0,sealedJournalCount:1,unsealedJournalCount:0,closeAuthorized:false,actualFinancialClose:false,writeCount:0,basis:'PERIOD_MOVEMENTS_ONLY',currencyCode:'THB',totalDebit:'11.02',totalCredit:'11.02',balanced:true});
const downloads=[],blobs=new Map();
const create=URL.createObjectURL.bind(URL),revoke=URL.revokeObjectURL.bind(URL);
URL.createObjectURL=b=>{const url=create(b);blobs.set(url,b);return url;};
URL.revokeObjectURL=url=>{blobs.delete(url);revoke(url);};
HTMLAnchorElement.prototype.click=function(){const b=blobs.get(this.href);if(!b||!this.download){transportError='Unexpected anchor';return;}const filename=this.download;void b.text().then(csv=>downloads.push({filename,csv}));};
const response=(data,status=200)=>new Response(JSON.stringify(status===200?{data}:{code:'SYN_DENIED'}),{status,headers:{'content-type':'application/json','cache-control':'private, no-store'}});
window.fetch=async(url,options={})=>{
 try{
  const p=new URL(String(url),location.href).pathname.replace('/api/v1',''),method=(options.method??'GET').toUpperCase();
  if(options.credentials!=='include'||options.cache!=='no-store')throw Error('Unexpected transport');
  if(actor==='foreign'||actor==='none'||!p.startsWith(rootPath+'/'))return response(null,404);
  const route=p.slice(rootPath.length);
  if(method!=='GET'){
   writes++;
   if(actor!=='closer'||method!=='POST'||route!=='/periods/'+period+'/lock')throw Error('Unexpected mutation');
   const body=JSON.parse(options.body);
   lockBodies.push(body);
   if(journalMismatch||!['normal','lose-lock-response','wrong-lock-receipt'].includes(closeMode)||new Headers(options.headers).get('X-CSRF-Token')!==syntheticCsrf||Object.keys(body).length!==1||body.expectedEvidenceFingerprint!==fingerprint)return response(null,409);
   if(closedAt===null){closedAt='2026-11-30T00:00:00.000Z';lockCommits++;}
   if(closeMode==='lose-lock-response'){closeMode='normal';return response(null,503);}
   if(closeMode==='wrong-lock-receipt')return response({...periodRow(),companyId:foreign});
   return response(periodRow());
  }
  if(route==='/accounts')return denyMaster?response(null,403):response(accounts);
  if(route==='/periods')return response([periodRow()]);
  if(route==='/projects'||route==='/periods/'+period+'/drafts')return response([]);
  if(route==='/periods/'+period+'/journals')return response(journalMismatch?[]:[sealedJournal]);
  if(route==='/periods/'+period+'/close-preflight'){
   closeReads++;
   if(closeMode==='deny')return response(null,403);
   if(closeMode==='mismatch')return response({...observation(),sealedJournalCount:2});
   return response(observation());
  }
  if(route==='/mapping')return response(null,404);
  if(route==='/periods/'+period+'/financial-movements'){
   pnlReads++;
   const m=pnlMode;pnlMode='normal';
   if(m==='deny')return response(null,403);
   if(m==='hold')await new Promise(resolve=>{release=resolve;});
   const balance=currentReport();
   const {rows,totalDebit,totalCredit,balanced,...meta}=balance;
   const classified=rows.filter(r=>['REVENUE','EXPENSE'].includes(r.accountType)).map(({net,...r})=>({...r,movement:r.accountType==='REVENUE'?r.credit:r.debit}));
   const source={balance,profitLoss:{...meta,reportType:'PROFIT_LOSS_MOVEMENTS_ONLY',rows:classified,sourceTotalDebit:totalDebit,sourceTotalCredit:totalCredit,
    classifiedDebit:withProfitLoss?'31.02':'0.00',classifiedCredit:withProfitLoss?'90.05':'0.00',otherDebit:withProfitLoss?'101.07':totalDebit,otherCredit:withProfitLoss?'42.04':totalCredit,
    revenueMovement:withProfitLoss?'90.05':'0.00',expenseMovement:withProfitLoss?'31.02':'0.00',netIncomeMovement:m==='malformed'?'0.01':withProfitLoss?'59.03':'0.00'}};
   return response(source);
  }
  if(route==='/periods/'+period+'/trial-balance-export'){
   reportReads++;
   const m=mode;mode='normal';
   if(m==='deny')return response(null,403);
   if(m==='malformed')return response({...currentReport(),totalDebit:'0.01'});
   if(m==='hold')await new Promise(resolve=>{release=resolve;});
   return response(currentReport());
  }
  throw Error('Unexpected route '+route);
 }catch(e){transportError=String(e);return response(null,500);}
};
const root=createRoot(document.getElementById('root'));
function mount(kind,language='en'){
 actor=kind;denyMaster=false;journalMismatch=false;closeMode='normal';closedAt=null;client?.clear();client=new QueryClient({defaultOptions:{queries:{retry:false}}});setCsrfToken(kind==='closer'?syntheticCsrf:null);
 const user={id:id(kind==='foreign'?'d':kind==='none'?'e':'c'),companyId:kind==='foreign'?foreign:company,email:'synthetic@example.invalid',displayName:'Synthetic',roleCodes:[],permissions:kind==='none'?[]:kind==='closer'?['accounting.synthetic.view','accounting.synthetic.periods']:['accounting.synthetic.view']};
 root.render(<QueryClientProvider key={++mountId} client={client}><Acc01SyntheticPanel user={user} scopeId={scope} language={language}/></QueryClientProvider>);
}
const norm=v=>(v??'').replace(/\s+/g,' ').trim();
const byLabel=label=>[...document.querySelectorAll('[role=combobox]')].filter(n=>(n.getAttribute('aria-labelledby')??'').split(' ').some(i=>norm(document.getElementById(i)?.textContent)===label));
const buttons=label=>[...document.querySelectorAll('#root button')].filter(n=>norm(n.textContent)===label);
function locationOf(kind,label,index=0){
 let el;
 if(kind==='button')el=buttons(label)[index];
 if(kind==='select')el=byLabel(label)[index];
 if(kind==='option'){const box=byLabel(window.__acc01.activeLabel)[window.__acc01.activeIndex],menu=box?.getAttribute('aria-expanded')==='true'?document.getElementById(box.getAttribute('aria-controls')):null;el=[...(menu?.querySelectorAll('[role=option]')??[])].find(n=>norm(n.textContent)===label);}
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
window.__acc01={mount,activeLabel:'',activeIndex:0,locationOf,
 text:()=>norm(document.getElementById('root').textContent),
 buttonCount:label=>buttons(label).length,
 buttonEnabled:label=>buttons(label).some(el=>!el.disabled&&el.getAttribute('aria-disabled')!=='true'),
 selectText:(label,index=0)=>norm(byLabel(label)[index]?.textContent),
 table:()=>[...document.querySelectorAll('tbody tr')].map(r=>[...r.querySelectorAll('td')].map(c=>norm(c.textContent))),
 state:()=>structuredClone({downloads,reportReads,writes,transportError,pending:!!release,pnlReads,closeReads,lockBodies,closedAt,lockCommits}),
 journalMismatch:v=>{journalMismatch=v;},closeMode:v=>{closeMode=v;},
 profitLossFixture:v=>{withProfitLoss=v;},pnlMode:v=>{pnlMode=v;},mode:v=>{mode=v;},denyMaster:v=>{denyMaster=v;},release:()=>{const fn=release;release=null;fn?.();},
 diagnostics:()=>({actor,transportError,text:norm(document.getElementById('root').textContent).slice(-3500),queries:client?.getQueryCache().getAll().map(q=>({key:q.queryKey,status:q.state.status,fetch:q.state.fetchStatus}))})};
mount('viewer');
