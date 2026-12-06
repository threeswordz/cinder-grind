import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {freshPaymentRead} from './payment-action-context.ts';
import {parsePaymentRunHistory as parse,summarizeRecordedPaymentGroup as summarize} from './payment-run-history-response.ts';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const project=id(1),anchor=id(2),run=(n,submittedAt)=>({id:id(n),submittedAt,workflowCode:'PAY',members:[{paymentId:id(n+100),paymentNumber:'PAY-'+n,amount:'90071992547409.93',currencyCode:'THB',state:'APPROVED'}]});
const newer='2026-12-04T00:00:00.001Z',older='2026-12-04T00:00:00.000Z';
const page=(runs,hasMore=false)=>({data:{projectId:project,runs,hasMore}});
test('exclusive cursor response rejects the anchor at any position and malformed cursor',()=>{const r=page([run(3,newer),run(2,older)]);assert.throws(()=>parse(r,project,anchor),/INVALID/);assert.throws(()=>parse(page([]),project,'bad'),/INVALID/);assert.deepEqual(parse(page([]),project,anchor).data.runs,[]);});
test('descending time required but equal serialized timestamps preserve database order',()=>{const valid=page([run(3,newer),run(4,newer),run(5,older)]);assert.deepEqual(parse(valid,project,anchor),valid);assert.throws(()=>parse(page([run(3,older),run(4,newer)]),project,anchor),/INVALID/);});
test('exact valid full page with lookahead survives unchanged; anchor cannot appear as last group',()=>{const rows=Array.from({length:20},(_,i)=>run(i+3,older));assert.deepEqual(parse(page(rows,true),project,anchor),page(rows,true));rows[19]=run(2,older);assert.throws(()=>parse(page(rows,true),project,anchor),/INVALID/);});

test('group totals use exact satang and separate all current states without netting cancelled or rejected amounts',()=>{
 const m=(n,state,amount)=>({paymentId:id(n),paymentNumber:'PAY-'+n,state,amount,currencyCode:'THB'});
 const rows=[m(11,'APPROVED','90071992547409.93'),m(12,'SUBMITTED','1.20'),m(13,'CANCELLED','0.01'),m(14,'REJECTED','2')];
 assert.deepEqual(summarize(rows),{count:4,amount:'90071992547413.14',states:[{state:'SUBMITTED',count:1,amount:'1.20'},{state:'APPROVED',count:1,amount:'90071992547409.93'},{state:'REJECTED',count:1,amount:'2.00'},{state:'CANCELLED',count:1,amount:'0.01'}]});
 for(const bad of [[],[rows[0],rows[0]],[{...rows[0],currencyCode:'USD'}],[{...rows[0],amount:'1.001'}],[{...rows[0],amount:'0'}],[{...rows[0],state:'DRAFT'}]])assert.equal(summarize(bad),null);
});

// Execute the existing panel with synthetic hook/JSX seams; not a real React/browser or API test.
test('history panel hides retained group and review action during paused or unavailable reads',()=>{
 const ts=createRequire(import.meta.url)('typescript');
 const {outputText}=ts.transpileModule(readFileSync(new URL('./PaymentRunHistoryPanel.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}});
 const group=run(3,newer),response=parse(page([group]),project),selected=group.id;
 const jsx=(type,props)=>({type,props});
 const render=(extra={},busy=false)=>{
  const query={isSuccess:true,isError:false,isFetching:false,isPaused:false,data:response,refetch:()=>{},...extra};
  let calls=0;const opened=[];const exports={};
  const modules={'react':{useState:initial=>[calls++===0?selected:initial,()=>{}]},'@tanstack/react-query':{useQuery:()=>query},'@mui/material':Object.fromEntries(['Alert','Button','Card','CardContent','MenuItem','Stack','TextField','Typography'].map(k=>[k,k])),'react/jsx-runtime':{jsx,jsxs:jsx},'../api/finance':{paymentApi:{}},'./payment-action-context':{freshPaymentRead},'./payment-run-history-response':{summarizeRecordedPaymentGroup:summarize}};
  new Function('require','exports',outputText)(name=>{assert.ok(Object.hasOwn(modules,name),name);return modules[name];},exports);
  const root=exports.PaymentRunHistoryPanel({projectId:project,busy,onReview:id=>opened.push(id)});
  const nodes=[];const walk=n=>{if(Array.isArray(n))n.forEach(walk);else if(n&&typeof n==='object'){nodes.push(n);walk(n.props?.children);}};walk(root);
  return {nodes,opened};
 };
 const button=(r,label)=>r.nodes.find(n=>n.type==='Button'&&n.props.children===label);
 const current=render();assert.ok(current.nodes.some(n=>n.type==='Typography'&&Array.isArray(n.props.children)&&n.props.children.join('').includes('Recorded group total: THB 90071992547409.93')));const review=button(current,'Open recorded payment');assert.ok(review);assert.equal(review.props.disabled,false);review.props.onClick();assert.deepEqual(current.opened,[group.members[0].paymentId]);
 for(const extra of [{isPaused:true},{isFetching:true},{isSuccess:false,isError:true},{data:page([group],false),isPaused:true},{data:{data:{...response.data,projectId:id(99)}}}]){
  const result=render(extra);assert.equal(button(result,'Open recorded payment'),undefined,JSON.stringify(extra));assert.ok(!result.nodes.some(n=>n.type==='TextField'));assert.ok(!result.nodes.some(n=>n.type==='Typography'&&Array.isArray(n.props.children)&&n.props.children.join('').includes('Recorded group total:')));assert.ok(button(result,'Refresh submission history'));
 }
 const paused=render({isPaused:true});assert.ok(paused.nodes.some(n=>n.type==='Alert'&&n.props.severity==='error'&&n.props.children==='Submission history unavailable. Refresh to recheck access and evidence.'));
 const busy=render({},true);const busyReview=button(busy,'Open recorded payment');assert.equal(busyReview.props.disabled,true);busyReview.props.onClick();assert.deepEqual(busy.opened,[]);
});
