// Actual unmounted React/MUI component, strictly synthetic transport; no DB or real API.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {Acc01SyntheticPanel} from '/src/accounting/Acc01SyntheticPanel.tsx';
import {setCsrfToken} from '/src/api/client.ts';

const id=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const company=id('1'),foreign=id('2'),scope=id('3'),rule=id('4'),debit=id('5'),credit=id('6'),period=id('7');
const original=id('8'),reversal=id('9'),project=id('f');
const date='2026-11-01',end='2026-11-30',postedDate='2026-11-20',reverseDate='2026-11-21';
const rootPath='/accounting/synthetic-scopes/'+scope;
const caps={maker:['view','accounts','periods','mapping','draft'],poster:['view','post','reverse'],viewer:['view'],foreign:['view','accounts','periods','mapping','draft','post','reverse'],none:[]};
const check=(v,m)=>{if(!v)throw Error(m);};
const same=(a,b,m)=>check(JSON.stringify(a)===JSON.stringify(b),m);
const response=(data,status=200)=>new Response(JSON.stringify(status<400?{data}:{code:'SYNTHETIC_DENIAL',detail:'Synthetic fixture denial'}),{status,headers:{'content-type':'application/json','cache-control':'private, no-store'}});
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const accounts=[],periods=[],drafts=[],journals=[],commands=[],confirmations=[];
let mapping=null,actor='maker',transportError='',badPreview=true,malformedRead=false;
const validKey=k=>typeof k==='string'&&/^SYNTHETIC:[0-9a-f-]{36}$/.test(k);
const latest=k=>drafts.filter(d=>d.sourceEventKey===k).at(-1);
const periodOpen=()=>periods[0]&&!periods[0].closedAt;
const row=d=>({id:d.id,version:d.version,sourceEventKey:d.sourceEventKey,postingDate:d.postingDate,journal:d.journal});
const journalRow=j=>({id:j.id,sourceEventKey:j.sourceEventKey,postingDate:j.postingDate,reversesJournalId:j.reversesJournalId,draftRevisionId:j.draftRevisionId});
function normalizedAmount(s){
 check(typeof s==='string'&&/^\d+(\.\d{1,2})?$/.test(s),'Amount must remain exact decimal string');
 const [whole,fraction='']=s.split('.');
 return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
}
function format(n){const a=n<0n?-n:n;return (n<0n?'-':'')+String(a/100n)+'.'+String(a%100n).padStart(2,'0');}
function verifyCommand(c){
 check(periodOpen()&&c.periodId===period&&c.ruleRevisionId===rule&&validKey(c.sourceEventKey)&&c.postingDate===postedDate,'Invalid synthetic command scope/date');
 check(c.lines.length===2,'Expected two actual journal line controls');
 same(c.lines.map(l=>[l.accountId,l.projectId,l.side]),[[debit,project,'DEBIT'],[credit,null,'CREDIT']],'Wrong mapped lines');
 const amounts=c.lines.map(l=>normalizedAmount(l.amount));
 check(amounts[0]>0n&&amounts[0]===amounts[1],'Unbalanced synthetic command');
 return {debit:format(amounts[0]),credit:format(amounts[1]),lines:c.lines.map(l=>({...l,amount:format(normalizedAmount(l.amount))}))};
}
function drill(j){
 return {...journalRow(j),periodId:period,sourceType:'SYNTHETIC_GENERAL',currencyCode:'THB',ruleRevisionId:rule,rule:{ruleCode:'SYNTHETIC',version:1,evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY'},
 reversal:j.reversal,lines:j.lines.map((l,i)=>({...l,lineNo:i+1,account:{code:accounts.find(a=>a.id===l.accountId).code,name:accounts.find(a=>a.id===l.accountId).name}}))};
}
function balance(){
 const totals=new Map();
 for(const j of journals)for(const l of j.lines){
  const t=totals.get(l.accountId)??{debit:0n,credit:0n};
  t[l.side==='DEBIT'?'debit':'credit']+=normalizedAmount(l.amount);totals.set(l.accountId,t);
 }
 return [...totals].map(([accountId,t])=>({accountId,debit:format(t.debit),credit:format(t.credit),net:format(t.debit-t.credit)}));
}
window.fetch=async(url,options={})=>{
 try{
  const p=new URL(String(url),location.href).pathname.replace('/api/v1',''),method=(options.method??'GET').toUpperCase();
  if(p==='/auth/csrf')return response({csrfToken:'synthetic-csrf'});
  check(options.credentials==='include'&&options.cache==='no-store','Expected canonical credentialed no-store transport');
  if(actor==='foreign'||actor==='none'||!p.startsWith(rootPath+'/'))return response(null,404);
  const route=p.slice(rootPath.length),write=method==='POST';
  check(method==='GET'||write,'Unexpected method');
  if(write)check(new Headers(options.headers).get('X-CSRF-Token')==='synthetic-csrf','Missing canonical CSRF token');
  const body=write?JSON.parse(String(options.body)):null;
  if(write)commands.push({actor,route,body:structuredClone(body)});
  const need=cap=>caps[actor].includes(cap);
  if(route==='/projects'&&!write)return response(actor==='viewer'?[]:[{id:project,projectCode:'SYN-PROJECT',projectName:'Synthetic project'}]);
  if(route==='/accounts'){
   if(!write){if(malformedRead)return json({});return response(accounts);}
   if(!need('accounts'))return response(null,403);
   check(body.code==='SYN-DEBIT'||body.code==='SYN-CREDIT','Unexpected account code');
   const a=body.code==='SYN-DEBIT';
   check(body.name===(a?'Synthetic debit':'Synthetic credit')&&body.accountType===(a?'ASSET':'EQUITY'),'Wrong chart account facts');
   const account={id:a?debit:credit,companyId:company,...body,isActive:true};
   if(!accounts.some(x=>x.id===account.id))accounts.push(account);
   return response(account,201);
  }
  if(route==='/periods'){
   if(!write)return response(periods);
   if(!need('periods'))return response(null,403);
   same(body,{startDate:date,endDate:end},'Wrong fiscal dates');
   if(!periods.length)periods.push({id:period,companyId:company,startDate:date,endDate:end,closedAt:null});
   return response(periods[0],201);
  }
  if(route==='/periods/'+period+'/lock'&&write){
   if(!need('periods'))return response(null,403);same(body,{},'Unexpected lock body');
   periods[0].closedAt='2026-11-29T00:00:00.000Z';return response(periods[0],201);
  }
  if(route==='/mapping'){
   if(!write)return mapping?response(mapping):response(null,404);
   if(!need('mapping'))return response(null,403);
   same(body,{ruleCode:'SYNTHETIC',version:1,mapping:{debitAccountIds:[debit],creditAccountIds:[credit]}},'Wrong pinned mapping');
   mapping={id:rule,...body,sourceType:'SYNTHETIC_GENERAL',evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY'};
   return response(mapping,201);
  }
  if(route==='/preview'&&write){
   if(!need('draft'))return response(null,403);
   const facts=verifyCommand(body);
   if(badPreview){badPreview=false;return json({},201);}
   return response({sourceEventKey:body.sourceEventKey,postingDate:body.postingDate,debit:facts.debit,credit:facts.credit,lines:facts.lines.map(l=>({...l,companyId:company}))},201);
  }
  if(route==='/drafts'&&write){
   if(!need('draft'))return response(null,403);
   const facts=verifyCommand(body.command),c=body.command;
   check(body.expectedVersion===(latest(c.sourceEventKey)?.version??0)&&!latest(c.sourceEventKey)?.journal,'Stale draft or already posted');
   check(typeof body.draftId==='string'&&body.draftId.length===36&&!drafts.some(d=>d.id===body.draftId),'Invalid draft identity');
   const d={id:body.draftId,version:body.expectedVersion+1,sourceEventKey:c.sourceEventKey,periodId:period,ruleRevisionId:rule,postingDate:c.postingDate,lines:facts.lines,journal:null};
   drafts.push(d);return response({id:d.id,version:d.version,sourceEventKey:d.sourceEventKey},201);
  }
  if(route.startsWith('/drafts/')){
   const [, ,draftId,action]=route.split('/'),d=drafts.find(x=>x.id===draftId);
   if(!d)return response(null,404);
   if(!write)return response(d);
   if(action!=='post'||!need('post'))return response(null,403);
   check(periodOpen()&&latest(d.sourceEventKey)===d&&body.expectedVersion===d.version,'Wrong exact draft post');
   if(!d.journal){d.journal={id:original};journals.push({id:original,sourceEventKey:d.sourceEventKey,postingDate:d.postingDate,reversesJournalId:null,draftRevisionId:d.id,reversal:null,lines:structuredClone(d.lines)});}
   return response({id:original,sourceEventKey:d.sourceEventKey},201);
  }
  if(!write&&route==='/periods/'+period+'/drafts')return response(drafts.map(row));
  if(!write&&route==='/periods/'+period+'/journals')return response(journals.map(journalRow));
  if(!write&&route==='/periods/'+period+'/trial-balance')return response(balance());
  if(route.startsWith('/journals/')){
   const [, ,value,action]=route.split('/');
   if(!write){const j=journals.find(x=>x.sourceEventKey===decodeURIComponent(value));return j?response(drill(j)):response(null,404);}
   if(action!=='reverse'||!need('reverse'))return response(null,403);
   const j=journals.find(x=>x.id===value);
   check(j?.id===original&&!j.reversal&&periodOpen()&&body.periodId===period&&body.postingDate===reverseDate&&validKey(body.sourceEventKey)&&body.sourceEventKey!==j.sourceEventKey,'Wrong linked reversal');
   j.reversal={id:reversal,sourceEventKey:body.sourceEventKey};
   journals.push({id:reversal,sourceEventKey:body.sourceEventKey,postingDate:body.postingDate,reversesJournalId:j.id,draftRevisionId:null,reversal:null,lines:j.lines.map(l=>({...l,side:l.side==='DEBIT'?'CREDIT':'DEBIT'}))});
   return response(j.reversal,201);
  }
  throw Error('Unexpected transport '+actor+' '+method+' '+route);
 }catch(e){transportError=String(e);return response(null,500);}
};
const root=createRoot(document.getElementById('root'));
let client=null,mountId=0;
function mount(kind,language='en'){
 actor=kind;client?.clear();client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});setCsrfToken(null);
 const user={id:kind==='maker'?id('a'):kind==='poster'?id('b'):kind==='viewer'?id('c'):kind==='foreign'?id('d'):id('e'),companyId:kind==='foreign'?foreign:company,email:'synthetic@example.invalid',displayName:'Synthetic '+kind,roleCodes:[],permissions:caps[kind].map(c=>'accounting.synthetic.'+c)};
 root.render(<QueryClientProvider key={++mountId} client={client}><Acc01SyntheticPanel user={user} scopeId={scope} language={language}/></QueryClientProvider>);
}
const norm=v=>(v??'').replace(/\s+/g,' ').trim();
const byLabel=(label,role)=>{
 if(role==='combobox')return [...document.querySelectorAll('[role=combobox]')].filter(n=>(n.getAttribute('aria-labelledby')??'').split(' ').some(i=>norm(document.getElementById(i)?.textContent)===label));
 return [...document.querySelectorAll('label')].filter(n=>norm(n.textContent)===label).map(n=>document.getElementById(n.htmlFor)).filter(Boolean);
};
const buttons=label=>[...document.querySelectorAll('#root button')].filter(n=>norm(n.textContent)===label);
const element=(kind,label,index=0)=>{
 if(kind==='button')return buttons(label)[index];
 if(kind==='field')return byLabel(label,'field')[index];
 if(kind==='select')return byLabel(label,'combobox')[index];
 if(kind==='option'){
  const box=byLabel(window.__acc01.activeLabel,'combobox')[window.__acc01.activeIndex];
  const menu=box?.getAttribute('aria-expanded')==='true'?document.getElementById(box.getAttribute('aria-controls')):null;
  return [...(menu?.querySelectorAll('[role=option]')??[])].find(n=>norm(n.textContent)===label);
 }
};
function locationOf(kind,label,index=0){
 const el=element(kind,label,index);
 if(!el||el.disabled||el.getAttribute('aria-disabled')==='true'||el.closest('.Mui-disabled'))return null;
 el.scrollIntoView({block:'center',inline:'center'});
 const r=el.getBoundingClientRect();
 if(!r.width||!r.height)return null;
 const x=r.left+r.width/2,y=r.top+r.height/2;
 const top=document.elementFromPoint(x,y);
 return top&&(top===el||el.contains(top))?{x,y}:null;
}
function setField(label,value,index=0){
 const el=element('field',label,index);
 check(el&&!el.disabled,'Missing or disabled field '+label);
 const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
 Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);
 el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));
}
window.__acc01={mount,activeLabel:'',activeIndex:0,locationOf,setField,
 text:()=>norm(document.getElementById('root').textContent),
 buttonCount:label=>buttons(label).length,
 selectText:(label,index=0)=>norm(byLabel(label,'combobox')[index]?.textContent),
 table:()=>[...document.querySelectorAll('tbody tr')].map(r=>[...r.querySelectorAll('td')].map(c=>norm(c.textContent))),
 state:()=>structuredClone({accounts,periods,mapping,drafts,journals,commands,confirmations,transportError,actor}),
 malformedRead:v=>{malformedRead=v;},
 diagnostics:()=>({actor,transportError,text:norm(document.getElementById('root').textContent).slice(-3500),queries:client?.getQueryCache().getAll().map(q=>({key:q.queryKey,status:q.state.status,fetch:q.state.fetchStatus})),selectors:[...document.querySelectorAll('[role=combobox]')].map(n=>({label:n.getAttribute('aria-labelledby'),expanded:n.getAttribute('aria-expanded'),controls:n.getAttribute('aria-controls'),text:norm(n.textContent)})),menus:[...document.querySelectorAll('[role=listbox]')].map(n=>norm(n.textContent))})};
mount('maker');
