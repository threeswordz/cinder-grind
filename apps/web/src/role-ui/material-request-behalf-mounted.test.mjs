import assert from 'node:assert/strict';
import test from 'node:test';
import {withMountedPage} from './mounted-page.mjs';

// The real Material requests screen in headless Chrome with a stubbed API (owner decision D14).
const fixture=`
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {MaterialRequestsPanel} from '/src/inventory/MaterialRequestsPanel.tsx';
const state=window.mounted={departed:true,sent:[]};
const people=[{id:'gone',employeeName:'Departed worker'},{id:'keeper',employeeName:'Synthetic storekeeper'}];
const detail=()=>({id:'r1',projectId:'p1',version:3,requestDate:'2026-02-02T00:00:00.000Z',requester:{id:'gone',employeeName:'Departed worker'},warehouse:{id:'w1',warehouseName:'Site store'},revisions:[],
  lines:[{id:'l1',lineNo:1,material:{id:'m1',materialCode:'M1',materialName:'Cement'},uom:{id:'u1',uomCode:'BAG'},requestedQuantity:'5.0000',issuedQuantity:'5.0000',remainingQuantity:'0.0000',acknowledgedQuantity:'0.0000',fulfillment:'ISSUED',requestStockBasis:null,
    issueLinks:[{id:'k1',quantity:'5.0000',sourceUomCode:'BAG',issue:{id:'i1',issueNumber:'MI-1'},currentlyIssued:true,returnedStockQuantity:null,stockEffect:null,receipts:[],departedRecipient:state.departed?{id:'gone',employeeName:'Departed worker'}:null}]}]});
const reply=data=>new Response(JSON.stringify({data}),{status:200,headers:{'Content-Type':'application/json'}});
window.fetch=async(input,init={})=>{
  const url=new URL(String(input)),path=url.pathname.replace('/api/v1','');
  if(path==='/auth/csrf')return reply({csrfToken:'synthetic'});
  if(init.method==='POST'){state.sent.push([path,JSON.parse(init.body)]);return reply({id:'r1',version:4});}
  if(path==='/inventory/material-requests/projects')return reply([{id:'p1',projectCode:'P1',projectName:'Synthetic site'}]);
  if(path==='/inventory/material-requests')return reply({items:[detail()],nextCursor:null});
  if(path==='/inventory/material-requests/r1')return reply(detail());
  if(path==='/inventory/material-requests/choices')return reply({items:people,nextCursor:null});
  if(path.includes('documents'))return reply([{id:'d1',isActive:true,mimeType:'application/pdf',fileName:'signed.pdf'}]);
  return reply([]);
};
state.field=label=>[...document.querySelectorAll('.MuiTextField-root')].find(row=>row.querySelector('label')?.textContent.replace(/[^A-Za-z ]/g,'').trim()===label);
state.choose=(label,option)=>{
  // A menu that is still closing must not answer for the next field.
  if(state.closing&&document.querySelector('[role=listbox]'))return false;
  state.closing=false;
  const box=state.field(label)?.querySelector('[role=combobox]');
  if(!box||box.getAttribute('aria-disabled')==='true')return false;
  const row=[...document.querySelectorAll('[role=option]')].find(item=>item.textContent.includes(option));
  if(!row){box.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));return false;}
  row.click();state.closing=true;return true;
};
state.type=(label,value)=>{
  const input=state.field(label)?.querySelector('input');if(!input)return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));return true;
};
state.press=label=>{const button=[...document.querySelectorAll('button')].find(row=>row.textContent.startsWith(label));if(!button||button.disabled)return false;button.click();return true;};
const client=new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});
state.show=()=>createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><MaterialRequestsPanel permissions={['inventory.material_request.view','inventory.material_request.acknowledge','inventory.issue.view','documents.document.view']}/></QueryClientProvider>);
`;

test('a departed recipient is named, cannot be changed, and the receipt is sent as recorded on their behalf',async()=>{
  await withMountedPage(fixture,async({load,evaluate,until,errors})=>{
    for(const departed of [true,false]){
      await load();
      await evaluate(`mounted.departed=${departed};mounted.show()`);
      await until("mounted.choose('Project','P1')");
      await until("mounted.press('Open request')");
      await until("Boolean(mounted.field('Actual issuer'))");
      // A recipient still on the Project is chosen as before; a departed one is stated, not offered.
      assert.equal(await evaluate("Boolean(mounted.field('Actual recipient'))"),!departed);
      assert.equal(await evaluate("document.body.innerText.includes('has left the Project')"),departed);
      if(!departed)await until("mounted.choose('Actual recipient','Departed worker')");
      await until("mounted.choose('Actual issuer','Synthetic storekeeper')");
      await until("mounted.type('Received at','2026-02-03T10:00')");
      await until("mounted.choose('Signed evidence','signed.pdf')");
      await until("mounted.type('Reason','Signed delivery note')");
      await evaluate("document.querySelector('input[type=checkbox]').click()");
      await until("mounted.press('Record signed receipt')");
      await until('mounted.sent.length===1');
      const [path,body]=JSON.parse(await evaluate('JSON.stringify(mounted.sent[0])'));
      assert.equal(path,'/inventory/material-requests/r1/receipts');
      assert.deepEqual([body.recipientEmployeeId,body.onBehalf,body.documentId,body.expectedVersion],['gone',departed?true:undefined,'d1',3]);
    }
    assert.deepEqual(errors,[]);
  });
});
