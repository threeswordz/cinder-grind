// Fixture rendered only from the owned disposable native Accounting runner.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {OperationalGlRuleWorkbench} from './src/accounting/OperationalGlRuleWorkbench';
import {operationalGlRuleApiPort} from './src/accounting/operational-gl-rule-api';
import {OperationalCloseWorkbench} from './src/accounting/OperationalCloseWorkbench';
import {OperationalPaymentWorkbench} from './src/accounting/OperationalPaymentWorkbench';
import {OperationalInvoiceWorkbench} from './src/accounting/OperationalInvoiceWorkbench';
import {operationalCloseApiPort,operationalBankApiPort,operationalSettlementApiPort,operationalPaymentApiPort,operationalInvoiceApiPort,operationalVatApiPort,operationalFinancialEvidenceApiPort} from './src/accounting/operational-review-api';
import {setCsrfToken} from './src/api/client';

const root=createRoot(document.getElementById('root'));
const originalFetch=window.fetch.bind(window);
const commands=[];let loseRoute=null;
window.fetch=async(input,init)=>{
 const response=await originalFetch(input,init);
 const route=typeof input==='string'?input:'';
 if(route.startsWith('/api/v1/accounting/operational/')){
  commands.push({route,body:JSON.parse(String(init?.body)),status:response.status});
  if(loseRoute===route&&response.ok){loseRoute=null;throw Error('DISPOSABLE_LOST_RESPONSE_AFTER_REAL_HTTP_COMMIT');}
 }
 return response;
};
function mount(scope,accounts,permissions,csrf){
 setCsrfToken(csrf);
 root.render(<OperationalGlRuleWorkbench scope={scope} projectLabel="Disposable Accounting project" accounts={accounts} permissions={permissions} port={operationalGlRuleApiPort(scope,accounts)}/>);
}
function mountClose(scope,permissions,csrf){
 setCsrfToken(csrf);
 root.render(<OperationalCloseWorkbench scope={scope} permissions={permissions} port={operationalCloseApiPort(scope)} financialPort={operationalFinancialEvidenceApiPort(scope)} bankPort={operationalBankApiPort(scope)} settlementPort={operationalSettlementApiPort(scope)}/>);
}
function mountPayment(scope,permissions,csrf){
 setCsrfToken(csrf);
 root.render(<OperationalPaymentWorkbench scope={scope} permissions={permissions} port={operationalPaymentApiPort(scope)}/>);
}
function mountInvoice(scope,permissions,csrf){
 setCsrfToken(csrf);
 root.render(<OperationalInvoiceWorkbench scope={scope} permissions={permissions} port={operationalInvoiceApiPort(scope)} vatPort={operationalVatApiPort(scope)}/>);
}
const norm=v=>(v??'').replace(/\s+/g,' ').trim();
const byLabel=(label,role)=>{
 if(role==='combobox')return [...document.querySelectorAll('[role=combobox]')].filter(n=>(n.getAttribute('aria-labelledby')??'').split(' ').some(i=>norm(document.getElementById(i)?.textContent)===label));
 return [...document.querySelectorAll('label')].filter(n=>norm(n.textContent)===label).map(n=>document.getElementById(n.htmlFor)).filter(Boolean);
};
const buttons=label=>[...document.querySelectorAll('#root button')].filter(n=>norm(n.textContent)===label);
function element(kind,label,index=0){
 if(kind==='checkbox')return [...document.querySelectorAll('label')].find(n=>norm(n.textContent)===label);
 if(kind==='button')return buttons(label)[index];
 if(kind==='field')return byLabel(label,'field')[index];
 if(kind==='select')return byLabel(label,'combobox')[index];
 if(kind==='option'){
  const box=byLabel(window.__heldRule.activeLabel,'combobox')[0];
  const menu=box?.getAttribute('aria-expanded')==='true'?document.getElementById(box.getAttribute('aria-controls')):null;
  return [...(menu?.querySelectorAll('[role=option]')??[])].find(n=>norm(n.textContent)===label);
 }
}
function selectOptions(label){
 const box=byLabel(label,'combobox')[0];
 const menu=box?.getAttribute('aria-expanded')==='true'?document.getElementById(box.getAttribute('aria-controls')):null;
 if(!menu||!menu.contains(document.activeElement))return null;
 return [...menu.querySelectorAll('[role=option]')].map(n=>norm(n.textContent));
}
function locationOf(kind,label,index=0){
 const el=element(kind,label,index);
 if(!el||el.disabled||el.getAttribute('aria-disabled')==='true'||el.closest('.Mui-disabled'))return null;
 el.scrollIntoView({block:'center',inline:'center'});
 const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,top=document.elementFromPoint(x,y);
 return r.width&&r.height&&top&&(top===el||el.contains(top))?{x,y}:null;
}
function setField(label,value){
 const el=element('field',label);
 if(!el||el.disabled)throw Error('Missing or disabled field '+label);
 Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(el,value);
 el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));
}
window.__heldRule={mount,mountClose,mountPayment,mountInvoice,locationOf,setField,activeLabel:'',text:()=>norm(document.getElementById('root').textContent),
 buttonCount:label=>buttons(label).length,selectOptions,selectText:label=>norm(byLabel(label,'combobox')[0]?.textContent),
 fieldValue:label=>element('field',label)?.value??null,
 lose:route=>{loseRoute='/api/v1/accounting/operational/rules/'+route;},
 loseVAT:()=>{loseRoute='/api/v1/accounting/operational/invoices/vat/validate-and-post';},
 loseInvoice:()=>{loseRoute='/api/v1/accounting/operational/invoices/validate-and-post';},
 losePayment:()=>{loseRoute='/api/v1/accounting/operational/payments/batch/post';},
 commands:()=>structuredClone(commands),
 queueIndex:code=>buttons('Review exact revision').findIndex(n=>norm(n.closest('.MuiPaper-root')?.textContent).includes(code)),
};
