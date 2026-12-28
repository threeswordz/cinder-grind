import assert from 'node:assert/strict';
import test from 'node:test';
import {withMountedPage} from './mounted-page.mjs';

const fixture=`
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {VoucherButton} from '/src/finance/VoucherButton.tsx';
window.mounted={prints:0};window.print=()=>{window.mounted.prints+=1;};
window.fetch=async()=>new Response(JSON.stringify({data:{company:{name:'Synthetic company',taxId:'0000000000000',address:'Synthetic address'},project:null}}),{headers:{'Content-Type':'application/json'}});
const voucher=name=>({title:'Voucher '+name,note:null,reference:'PC-'+name,date:null,party:['Pay to','Payee '+name],details:[],lines:[],amount:'1.00',paidAmountBlank:false,approvals:[],signatures:['Payee'],projectId:null});
createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
  <p>Screen text</p>{['A','B'].map(name=><section key={name}><VoucherButton voucher={voucher(name)} companyId="c"/></section>)}</QueryClientProvider>);
// What paper would show: visible text only.
window.mounted.paper=()=>['Screen text','Payee A','Payee B'].filter(text=>{
  const node=[...document.querySelectorAll('p')].find(row=>row.textContent.includes(text));
  return Boolean(node)&&getComputedStyle(node).visibility==='visible';
});
window.mounted.press=(section,index)=>document.querySelectorAll('section')[section].querySelectorAll('button')[index].click();
`;

test('print shows only the voucher whose button was pressed, with several open',async()=>{
  await withMountedPage(fixture,async({load,evaluate,until,send,errors})=>{
    await load();
    await until("document.querySelectorAll('section button').length===2");
    await evaluate('mounted.press(0,0);mounted.press(1,0)');
    await until("document.body.innerText.includes('Payee A')&&document.body.innerText.includes('Payee B')");
    await send('Emulation.setEmulatedMedia',{media:'print'});
    const paper=async()=>{await evaluate('new Promise(done=>setTimeout(done,100))');return evaluate('mounted.paper()');};
    // Button 0 closes the voucher; button 1 prints it.
    for(const [section,payee] of [[0,'Payee A'],[1,'Payee B'],[0,'Payee A']]){
      await evaluate('mounted.press('+section+',1)');
      assert.deepEqual(await paper(),[payee]);
    }
    assert.equal(await evaluate('mounted.prints'),3);
    // Once the printed voucher is closed, the browser's own print covers the one still open.
    await evaluate('mounted.press(0,0)');
    assert.deepEqual(await paper(),['Payee B']);
    await evaluate('mounted.press(1,0)');
    assert.deepEqual(await paper(),['Screen text']);
    await send('Emulation.setEmulatedMedia',{media:''});
    assert.deepEqual(errors,[]);
  });
});
