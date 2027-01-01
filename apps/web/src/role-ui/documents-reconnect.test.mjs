import assert from 'node:assert/strict';
import test from 'node:test';
import {withMountedPage} from './mounted-page.mjs';

// The real Documents screen with a stubbed API. `mode` decides how the next Project list answers.
const fixture=`
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {DocumentsPanel} from '/src/documents/DocumentsPanel.tsx';
const wait=ms=>new Promise(done=>setTimeout(done,ms));
const type={id:'t1',documentTypeCode:'RPT',documentTypeName:'Report'},state=window.mounted={mode:'ok',lists:0,sent:[],release:null};
const reply=(data,status=200)=>new Response(JSON.stringify(status===200?{data}:{detail:'Refused',code:'PERMISSION_DENIED'}),{status,headers:{'Content-Type':'application/json'}});
window.fetch=async(input,init={})=>{
  const path=new URL(String(input)).pathname.replace('/api/v1','');
  if(path==='/auth/csrf')return reply({csrfToken:'synthetic'});
  if(path==='/documents/projects'){
    const mode=state.mode;await wait(120);state.lists+=1;
    if(mode==='network')throw new TypeError('Failed to fetch');
    if(mode==='refused')return reply(null,403);
    return reply([{id:'p2',projectCode:'P2',projectName:'Other site'},...(mode==='removed'?[]:[{id:'p1',projectCode:'P1',projectName:'Synthetic site'}])]);
  }
  if(path==='/documents/type-options')return reply([type]);
  if(path.endsWith('/targets/options'))return reply({wbs:[{id:'w1',wbsCode:'W1',wbsName:'Ground works',parentId:null}],activities:[]});
  if(init.method==='POST'){
    state.sent.push(init.body.get('file').name);
    if(state.sent.length===1)await new Promise(done=>{state.release=done;});
    return reply({id:'d'+state.sent.length,documentTypeId:'t1'});
  }
  return reply([]);
};
state.choose=(label,option)=>{
  const field=[...document.querySelectorAll('.MuiTextField-root')].find(row=>row.querySelector('label')?.textContent.replace(/[^A-Za-z ]/g,'').trim()===label);
  const box=field?.querySelector('[role=combobox]');
  if(!box||box.getAttribute('aria-disabled')==='true')return false;
  const row=()=>[...document.querySelectorAll('[role=option]')].find(item=>item.textContent.includes(option));
  if(!row()){box.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));return false;}
  row().click();return true;
};
state.attach=()=>{
  const input=document.querySelector('input[aria-label="Document files"]'),files=new DataTransfer();
  for(const name of ['one.pdf','two.pdf','three.pdf'])files.items.add(new File(['synthetic'],name,{type:'application/pdf'}));
  input.files=files.files;input.dispatchEvent(new Event('change',{bubbles:true}));
};
state.press=label=>{const button=[...document.querySelectorAll('button')].find(row=>row.textContent===label);if(!button||button.disabled)return false;button.click();return true;};
const client=new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});
createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><DocumentsPanel permissions={['documents.document.view','documents.document.upload','documents.document.link']}/></QueryClientProvider>);
`;

async function batchThrough({load,evaluate,until,errors},mode){
  await load();
  await until("mounted.choose('Project','P1')");
  await until("mounted.choose('WBS','W1')");
  await until("Boolean(document.querySelector('input[aria-label=\"Document files\"]:not(:disabled)'))");
  await until("mounted.choose('Upload document type','RPT')");
  await evaluate('mounted.attach()');
  await until("mounted.press('Upload 3 files')");
  await until('Boolean(mounted.release)','the first file was not sent');
  // The connection drops and comes back while the first file is still being sent.
  await evaluate(`mounted.mode=${JSON.stringify(mode)};mounted.before=mounted.lists;window.dispatchEvent(new Event('offline'));window.dispatchEvent(new Event('online'))`);
  await until('mounted.lists>mounted.before','the Project list was not read again');
  // Let the page show the new answer before the first file finishes.
  await evaluate('new Promise(done=>setTimeout(done,150))');
  await evaluate('mounted.release()');
  await evaluate('new Promise(done=>setTimeout(done,500))');
  assert.deepEqual(errors,[]);
  return evaluate("({sent:mounted.sent,uploaded:document.body.innerText.split('— Uploaded').length-1,open:Boolean(document.querySelector('input[aria-label=\"Document files\"]'))})");
}
const all={sent:['one.pdf','two.pdf','three.pdf'],uploaded:3,open:true},closed={sent:['one.pdf'],uploaded:0,open:false};

test('a document batch survives a reconnect, and stops when Project access is gone',async t=>{
  await withMountedPage(fixture,async page=>{
    for(const [name,mode,expected] of [
      ['a reconnect loses no file and no result','ok',all],
      ['a Project list that cannot be read keeps the batch and its results','network',all],
      ['a fresh list without the Project closes the workspace','removed',closed],
      ['a refusal from the server closes the workspace','refused',closed],
    ])await t.test(name,async()=>assert.deepEqual(await batchThrough(page,mode),expected));
  });
});
