// Actual Chromium + held Nest HTTP + real disposable PostgreSQL. No fixture
// credentials in command line, logs, browser storage, URLs or source files.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

export async function runOperationalRuleBrowser({apiOrigin,scope,accounts,maker,checker,viewer,inspect,closeReview,paymentReview,invoiceReview,vatRuleReview,vatPostingReview,financialReview}){
 assert.ok(process.env.NODE_ENV==='test'&&process.env.ACC_EXPANSION_NATIVE_TEST==='YES'&&process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted');
 const target=new URL(apiOrigin);assert.ok(target.protocol==='http:'&&target.hostname==='127.0.0.1'&&target.port&&target.pathname==='/'&&!target.search&&!target.hash&&!target.username&&!target.password);
 const root=fileURLToPath(new URL('../../apps/web/',import.meta.url)),require=createRequire(path.join(root,'package.json'));
 const {createServer,transformWithOxc}=await import(pathToFileURL(require.resolve('vite')).href);
 const chrome=['google-chrome','chromium','chromium-browser'].find(bin=>spawnSync(bin,['--version'],{stdio:'ignore'}).status===0);
 assert.ok(chrome,'Actual Chromium required for held Accounting proof');
 const temporary=await mkdtemp(path.join(os.tmpdir(),'erp-held-rule-browser-'));
 const fixture=await readFile(new URL('./operational-gl-rule-browser-fixture.tsx',import.meta.url),'utf8');
 let vite,child,ws,seq=0;
 const pending=new Map(),sleep=ms=>new Promise(r=>setTimeout(r,ms));
 function send(method,params={}){
  return new Promise((resolve,reject)=>{
   const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},15000);
   pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));
  });
 }
 async function evaluate(expression){
  const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if(r.exceptionDetails)throw Error('Held browser fixture evaluation failed');
  return r.result.value;
 }
 const call=(name,...args)=>evaluate('window.__heldRule.'+name+'(...'+JSON.stringify(args)+')');
 async function until(fn,label,ms=20000){
  const end=Date.now()+ms;while(Date.now()<end){const v=await fn();if(v)return v;await sleep(80);}
  throw Error(label);
 }
 async function click(kind,label,index=0){
  const point=await until(()=>call('locationOf',kind,label,index),'Missing clickable '+kind+' '+label);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  await send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',buttons:1,clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',buttons:0,clickCount:1});
 }
 const button=(label,index=0)=>click('button',label,index);
 const seen=text=>until(async()=>(await call('text')).includes(text),'Missing rendered '+text);
 async function select(label,value){
  await evaluate('window.__heldRule.activeLabel='+JSON.stringify(label));
  await click('select',label);
  const options=await until(()=>call('selectOptions',label),'Missing focused menu '+label);
  const index=options.indexOf(value);assert.ok(index>=0,'Missing menu option '+label);
  // A portaled MUI menu animates and can move below the pointer while
  // scrolling. Navigate the actual focused options with real CDP keys.
  async function key(name,keyCode){
   const args={key:name,code:name,windowsVirtualKeyCode:keyCode,nativeVirtualKeyCode:keyCode};
   await send('Input.dispatchKeyEvent',{type:'rawKeyDown',...args});
   await send('Input.dispatchKeyEvent',{type:'keyUp',...args});
  }
  await sleep(250);
  await key('Home',36);
  for(let i=0;i<index;i++)await key('ArrowDown',40);
  await key('Enter',13);
  await until(async()=>await call('selectText',label)===value,'Select readback '+label);
 }
 async function field(label,value){
  await until(()=>call('locationOf','field',label),'Missing field '+label);
  await call('setField',label,value);
  await until(async()=>await call('fieldValue',label)===value,'Field readback '+label);
 }
 // Use actual browser text insertion for the bank preparation controls;
 // the multiline normalized statement has a distinct textarea input.
 async function typeBankField(label,value){
  await click('field',label);
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:2});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:2});
  await send('Input.insertText',{text:value});
  await until(async()=>await call('fieldValue',label)===value,'Bank field readback '+label);
 }
 const pathPrefix='/api/v1/accounting/operational/rules/';
 try{
  vite=await createServer({root,configFile:false,define:{'import.meta.env.VITE_API_BASE_URL':JSON.stringify('/api/v1')},
   optimizeDeps:{include:['react','react-dom/client','react/jsx-runtime','@mui/material','@emotion/react','@emotion/styled']},
   server:{host:'127.0.0.1',port:0,hmr:false,proxy:{
    '^/api/v1/accounting/operational/(rules/(prepare|list|review|approve)|close/(review|bank/review|bank/export|allocations/review|report/export|allocations/export)|payments/(preview|post|batch/preview|batch/post)|invoices/(validation/preview|validate-and-post|rules/(prepare|review|approve)|vat/(preview|validate-and-post))|reviews/(tax|asset|payroll)(/export)?)$':{target:target.origin,rewrite:p=>p.slice('/api/v1'.length)}
   }},plugins:[{
    name:'held-operational-rule-fixture',
    configureServer(server){server.middlewares.use((req,res,next)=>{
     if(req.url!=='/__held-rule')return next();
     res.setHeader('Content-Type','text/html');res.setHeader('Cache-Control','no-store');
     res.end('<!doctype html><html><body><div id="root"></div><script type="module" src="/__held-rule.tsx"></script></body></html>');
    });},
    resolveId(id){if(id==='/__held-rule.tsx')return '\0held-rule.tsx';},
    async load(id){if(id==='\0held-rule.tsx')return transformWithOxc(fixture,path.join(root,'__held-rule.tsx'),{lang:'tsx',jsx:{runtime:'automatic'}});}
   }]});
  await vite.listen();
  const address=vite.httpServer.address();assert.ok(address&&typeof address==='object');
  const url='http://127.0.0.1:'+address.port+'/__held-rule';
  child=spawn(chrome,['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--no-proxy-server','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+temporary,'--window-size=1280,1000','--disable-background-timer-throttling','about:blank'],{stdio:['ignore','ignore','ignore']});
  let port;
  for(let i=0;i<150;i++){if(child.exitCode!==null)throw Error('Chromium exited');try{port=Number((await readFile(path.join(temporary,'DevToolsActivePort'),'utf8')).split('\n')[0]);if(port>0)break;}catch{}await sleep(100);}
  assert.ok(port,'Missing owned Chromium debugger');
  const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json(),page=targets.find(t=>t.type==='page');
  assert.ok(page?.webSocketDebuggerUrl,'Missing owned Chromium page');
  ws=new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  ws.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);if(m.error)p.reject(Error('CDP command rejected'));else p.resolve(m.result);}});
  await send('Page.enable');await send('Runtime.enable');await send('Network.enable');await send('Page.navigate',{url});
  await until(()=>evaluate('Boolean(window.__heldRule)'),'Fixture did not mount',30000);
  async function mount(actor){
   const installed=await send('Network.setCookie',{url,name:'erp_session',value:actor.credentials.sessionToken,httpOnly:true,sameSite:'Lax',path:'/'});
   assert.equal(installed.success,true);
   await call('mount',{...scope,userId:actor.user.id},accounts,actor.auth.permissions,actor.credentials.csrfToken);
  }
  async function mountReview(kind,actor){
   const installed=await send('Network.setCookie',{url,name:'erp_session',value:actor.credentials.sessionToken,httpOnly:true,sameSite:'Lax',path:'/'});
   assert.equal(installed.success,true);
   await call(kind,{...scope,userId:actor.user.id},actor.auth.permissions,actor.credentials.csrfToken);
  }
  if(financialReview){
   const {actor,january,february,wht,whtExtra,asset,payroll,emptyPayroll,exports}=financialReview;
   await send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:temporary});
   const downloadFinancial=async(label,key)=>{
    const expected=exports[key];await button(label);
    const bytes=await until(async()=>{try{return await readFile(path.join(temporary,expected.filename),'utf8');}catch{return null;}},'Missing financial CSV '+key);
    assert.equal(bytes,expected.csv);
    const calls=(await call('commands')).filter(x=>x.body.report===expected.report&&x.body.period?.periodId===expected.periodId);
    assert.equal(calls.length,1);assert.equal(calls[0].status,200);assert.equal(calls[0].body.command.expectedReviewPin,expected.reviewPin);
   };
   await mountReview('mountClose',actor);await field('GL period ID',january);await button('Review period evidence');await seen('Statutory, asset and payroll close evidence');
   for(const [label,value] of [['WHT project ID',scope.projectId],['WHT approved payment ID',wht.sourceId],['WHT declared document reference',wht.documentReference],['WHT document date',wht.documentDate],['WHT recorded payment (THB)',wht.recordedAmount],['WHT declared base (THB)',wht.proposedTaxBase],['WHT declared amount (THB)',wht.proposedTaxAmount]])await field(label,value);
   await button('Add WHT allocation source');await select('WHT direction 2','Inbound receipt');
   for(const [label,value] of [['WHT approved payment ID',whtExtra.sourceId],['WHT declared document reference',whtExtra.documentReference],['WHT document date',whtExtra.documentDate],['WHT recorded payment (THB)',whtExtra.recordedAmount],['WHT declared base (THB)',whtExtra.proposedTaxBase],['WHT declared amount (THB)',whtExtra.proposedTaxAmount]])await field(label+' 2',value);
   await button('Review WHT allocation');await seen('Declared WHT outbound THB 0.21 · Inbound THB 0.01 · Reviewed payments 2');await seen('Outbound recorded/base/tax THB 11.01 / 21.01 / 0.21 · Inbound recorded/base/tax THB 6.02 / 6.02 / 0.01');await seen('Declared document dates within selected period: 1/2');await button('Recheck WHT allocation');await seen('WHT allocation exact evidence rechecked');await downloadFinancial('Export WHT allocation CSV','wht');
   for(const [label,value] of [['Payroll earned month (YYYY-MM-01)',payroll.earnedMonth],['Payroll aggregate statement reference',payroll.statementReference],['Payroll declared gross (THB)',payroll.gross],['Payroll declared deductions (THB)',payroll.deductions],['Payroll declared net (THB)',payroll.net],['Payroll declared employer charges (THB)',payroll.employerCharges],['Payroll declared employer cost (THB)',payroll.employerCost]])await field(label,value);
   await button('Review payroll aggregate');await seen('Declared employer cost THB '+payroll.employerCost+' · Allowance approvals 1/1');await seen('Recorded full-month employment records 2 · Matching allowance sources 1 · Without matching source 1');await button('Recheck payroll aggregate');await seen('payroll aggregate exact evidence rechecked');await downloadFinancial('Export payroll aggregate CSV','payroll');
   await seen('Financial close is not authorized');
   await field('GL period ID',february);await button('Review period evidence');await seen('Statutory, asset and payroll close evidence');
   for(const [label,value] of [['Asset project ID',scope.projectId],['Asset proposed posting date',asset.proposedPostingDate],['Asset equipment ID',asset.rows[0].equipmentId],['Asset register version ID',asset.rows[0].registerVersionId],['Asset recorded cost (THB)',asset.rows[0].recordedCost],['Asset declared residual (THB)',asset.rows[0].proposedResidual],['Asset declared prior depreciation (THB)',asset.rows[0].declaredPriorDepreciation],['Asset proposed depreciation (THB)',asset.rows[0].proposedDepreciation],['Asset proposed basis reference',asset.rows[0].basisReference],['Asset debit account ID',asset.rows[0].debitAccountId],['Asset credit account ID',asset.rows[0].creditAccountId]])await field(label,value);
   await button('Add asset depreciation source');
   for(const [label,value] of [['Asset equipment ID',asset.rows[1].equipmentId],['Asset register version ID',asset.rows[1].registerVersionId],['Asset recorded cost (THB)',asset.rows[1].recordedCost],['Asset declared residual (THB)',asset.rows[1].proposedResidual],['Asset declared prior depreciation (THB)',asset.rows[1].declaredPriorDepreciation],['Asset proposed depreciation (THB)',asset.rows[1].proposedDepreciation],['Asset proposed basis reference',asset.rows[1].basisReference],['Asset debit account ID',asset.rows[1].debitAccountId],['Asset credit account ID',asset.rows[1].creditAccountId]])await field(label+' 2',value);
   await button('Review asset depreciation');await seen('Proposed total depreciation THB 0.04 · Reviewed assets 2');await seen('Declared cost THB 90071992547459.94 · Residual 0.02 · Prior depreciation 90071992547410.88 · Remaining basis 49.00');await seen('Proposed debit / credit THB 0.04 / 0.00');await seen('Remaining basis THB 0.00');await button('Recheck asset depreciation');await seen('asset depreciation exact evidence rechecked');await downloadFinancial('Export asset depreciation CSV','asset');await seen('Financial close is not authorized');
   for(const [label,value] of [['Payroll earned month (YYYY-MM-01)',emptyPayroll.earnedMonth],['Payroll aggregate statement reference',emptyPayroll.statementReference],['Payroll declared gross (THB)',emptyPayroll.gross],['Payroll declared deductions (THB)',emptyPayroll.deductions],['Payroll declared net (THB)',emptyPayroll.net],['Payroll declared employer charges (THB)',emptyPayroll.employerCharges],['Payroll declared employer cost (THB)',emptyPayroll.employerCost]])await field(label,value);
   await button('Review payroll aggregate');await seen('No selected allowance sources; approvals uncorroborated');await seen('Recorded full-month employment records 2 · Matching allowance sources 0 · Without matching source 2');await button('Recheck payroll aggregate');await seen('payroll aggregate exact evidence rechecked');await downloadFinancial('Export payroll aggregate CSV','emptyPayroll');
   await seen('Prior net debit / credit (THB): 35.01 / 35.01');await seen('Ending net debit / credit (THB): 35.01 / 35.01');
   for(const route of ['tax','asset','payroll']){const calls=(await call('commands')).filter(x=>x.route.endsWith('/reviews/'+route));assert.equal(calls.length,route==='payroll'?4:2);assert.ok(calls.every(x=>x.status===200));if(route!=='payroll')assert.equal(calls[0].body.rows.length,2);for(let i=0;i<calls.length;i+=2){assert.equal(calls[i].body.expectedReviewPin,null);assert.match(calls[i+1].body.expectedReviewPin,/^[a-f0-9]{64}$/);assert.deepEqual({...calls[i+1].body,expectedReviewPin:null},calls[i].body);}}
   await mountReview('mountClose',viewer);await until(async()=>!(await call('text')),'Unauthorized close actor retained financial evidence');
   console.log('ACC05_06_07_EXACT_FINANCIAL_CSV_BROWSER_DOWNLOAD_HTTP_PG_PASS');console.log('ACC05_WHT_ACC06_ASSET_ACC07_PAYROLL_ACC08_HELD_CLOSE_BROWSER_HTTP_PG_PASS');console.log('ACC05_06_MULTI_SOURCE_ACC07_COVERAGE_BROWSER_HTTP_PG_PASS');console.log('ACC05_06_CONTROL_TOTALS_ACC07_EMPTY_CUSTODY_ACC08_OPENING_BROWSER_HTTP_PG_PASS');return {};
  }
  if(vatRuleReview){
   const {proposal,reference,expectedPin}=vatRuleReview;
   await mountReview('mountInvoice',maker);await seen('Declared VAT configuration and posting');
   for(const [label,value] of [['VAT rule revision ID',proposal.revisionId],['VAT rule code',proposal.ruleCode],['VAT rule version',String(proposal.version)],['VAT effective from',proposal.effectiveFrom],['VAT effective through',proposal.effectiveThrough],['VAT rule debit account ID',proposal.debitAccountId],['VAT rule credit account ID',proposal.creditAccountId],['VAT allocation account ID',proposal.vatAllocation.accountId],['VAT approved policy reference',proposal.taxPolicyReference]])await field(label,value);
   await button('Prepare VAT rule');await seen('VAT rule PREPARED');await seen(expectedPin);
   assert.equal(await call('buttonCount','Approve exact VAT rule'),0);
   await mountReview('mountInvoice',checker);await field('Review VAT revision ID',proposal.revisionId);await button('Review VAT rule');await seen(expectedPin);
   await field('VAT independent approval reference',reference);await button('Approve exact VAT rule');await seen('VAT rule APPROVED');
   const calls=(await call('commands')).filter(x=>x.route.includes('/invoices/rules/'));assert.equal(calls.length,3);assert.ok(calls.every(x=>x.status===200));
   assert.deepEqual(calls[0].body,{scope,proposal});assert.equal(calls[2].body.expectedProposalPin,expectedPin);
   console.log('ACC05_OPERATIONAL_VAT_RULE_BROWSER_HTTP_PG_PASS');return {};
  }
  if(vatPostingReview){
   const {actor,selection,evidence,command,total}=vatPostingReview;
   await mountReview('mountInvoice',actor);await seen('Declared VAT configuration and posting');
   if(selection.kind==='AR')await select('VAT invoice kind','AR output VAT');
   for(const [label,value] of [['VAT invoice ID',selection.invoiceId],['Approved VAT revision ID',selection.revisionId],['VAT document reference',evidence.documentReference],['VAT document date',evidence.documentDate],['VAT declared base (THB)',evidence.base],['VAT declared tax (THB)',evidence.tax]])await field(label,value);
   await button('Review declared VAT invoice');await seen('VAT invoice total THB '+total);await seen(command.expectedTaxReviewPin);
   await field('VAT accounting evidence reference',command.accountingEvidenceReference);
   await click('checkbox','I validate the exact declared VAT allocation and approved mapping');
   await call('loseVAT');await button('Validate and post declared VAT invoice');await seen('VAT posting outcome not confirmed');
   await button('Retry identical VAT validation');await seen('Exact VAT posting replay confirmed');
   const calls=(await call('commands')).filter(x=>x.route.endsWith('/invoices/vat/validate-and-post'));
   assert.equal(calls.length,2);assert.deepEqual(calls[0].body,command);assert.deepEqual(calls[1].body,command);assert.ok(calls.every(x=>x.status===200));
   await mountReview('mountInvoice',viewer);await until(async()=>!(await call('text')),'Unauthorized VAT actor retained evidence');
   console.log('ACC05_OPERATIONAL_VAT_POSTING_BROWSER_HTTP_PG_PASS');return {};
  }
  if(invoiceReview){
   const {actor,selection,total,expectedPin,taxSelection,taxTotal,closeActor,closePeriodId}=invoiceReview;
   await mountReview('mountInvoice',actor);await seen('Invoice accounting validation');
   await field('Invoice ID',taxSelection.invoiceId);await field('Approved invoice rule revision ID',taxSelection.revisionId);
   await button('Review exact invoice');await seen('Invoice total THB '+taxTotal);
   await select('Accounting workflow','Declared VAT allocation review (held)');
   await field('Tax document reference','Disposable VAT document review');await field('Tax document date (YYYY-MM-DD)','2026-03-03');
   await field('Declared tax base (THB)','10.00');await field('Declared VAT (THB)','0.02');
   await button('Review declared VAT allocation');await seen('VAT_INPUT · Declared base THB 10.00 · VAT THB 0.02');
   await button('Recheck exact VAT evidence');await seen('Exact VAT evidence rechecked');
   const taxCalls=(await call('commands')).filter(x=>x.route.endsWith('/reviews/tax'));assert.equal(taxCalls.length,2);assert.equal(taxCalls[0].body.expectedReviewPin,null);assert.match(taxCalls[1].body.expectedReviewPin,/^[a-f0-9]{64}$/);
   assert.equal(await call('buttonCount','Validate and automatically post invoice'),0);
   await field('Invoice ID',selection.invoiceId);await field('Approved invoice rule revision ID',selection.revisionId);
   await button('Review exact invoice');await seen('Invoice total THB '+total);await seen(expectedPin);
   await field('Accounting evidence reference','Disposable accounting review of exact gross invoice');
   await click('checkbox','I validate that no separate tax journal lines are required under the approved mapping');
   await call('loseInvoice');await button('Validate and automatically post invoice');await seen('Posting outcome not confirmed');
   await button('Retry identical invoice validation');await seen('Exact invoice posting replay confirmed');
   const calls=(await call('commands')).filter(x=>x.route.endsWith('/invoices/validate-and-post'));
   assert.equal(calls.length,2);assert.deepEqual(calls[0].body,calls[1].body);assert.ok(calls.every(x=>x.status===200));
   assert.equal(calls[0].body.expectedSourcePin,expectedPin);
   await mountReview('mountInvoice',viewer);await until(async()=>!(await call('text')),'Unauthorized invoice actor retained evidence');
   console.log('ACC_D01_OPERATIONAL_INVOICE_VALIDATION_BROWSER_HTTP_PG_PASS');
   console.log('ACC05_OPERATIONAL_DECLARED_VAT_REVIEW_BROWSER_HTTP_PG_PASS');
   await mountReview('mountClose',closeActor);await seen('Period-close evidence review');
   await field('GL period ID',closePeriodId);await button('Review period evidence');
   await seen('Recorded journal census and admitted account movements');await seen('Admitted ledger debit / credit (THB): '+total+' / '+total);await seen('Recorded opening and ending movement reconciliation');await seen('Prior net debit / credit (THB): 35.01 / 35.01');await seen('Ending net debit / credit (THB): 8.94 / 8.94');
   await seen('Posted AP invoices: 1 · THB '+total);await seen('Invoice movement debits / credits (THB): '+total+' / '+total);await seen('Invoice posting completeness is unverified');
   await seen('Company-wide invoice candidate census');await seen('Awaiting source, account and tax validation');await seen('Invoice: '+taxSelection.invoiceId);
   await click('checkbox','Show only unposted or legacy invoice candidates');await seen('Invoice: '+selection.invoiceId);await seen('Protected journal in selected period');
   await click('checkbox','Show only unposted or legacy invoice candidates');
   console.log('ACC08_OPERATIONAL_INVOICE_CANDIDATE_CENSUS_BROWSER_HTTP_PG_PASS');
   await button('Recheck exact evidence');await seen('Exact evidence rechecked');
   console.log('ACC08_OPERATIONAL_INVOICE_CLOSE_RECONCILIATION_BROWSER_HTTP_PG_PASS');
   return {};
  }
  if(paymentReview){
   const {actor,selections,expectedPin,total}=paymentReview;
   await mountReview('mountPayment',actor);await seen('Approved payment journal review');
   await field('Payment ID 1',selections[0].paymentId);
   if(selections[0].direction==='INBOUND')await select('Direction 1','Inbound receipt');
   await button('Add payment');await field('Payment ID 2',selections[1].paymentId);
   if(selections[1].direction==='INBOUND')await select('Direction 2','Inbound receipt');
   await button('Preview approved payment journal');await seen('balanced THB '+total);await seen(expectedPin);
   await call('losePayment');await button('Post exact atomic batch');await seen('Posting outcome not confirmed');
   await button('Retry identical posting command');await seen('Exact posting replay confirmed');
   const calls=(await call('commands')).filter(x=>x.route.endsWith('/payments/batch/post'));
   assert.equal(calls.length,2);assert.deepEqual(calls[0].body,calls[1].body);assert.ok(calls.every(x=>x.status===200));
   assert.equal(calls[0].body.expectedBatchReviewPin,expectedPin);
   await mountReview('mountPayment',viewer);await seen('Approved payment journal review');
   assert.equal(await call('buttonCount','Post exact atomic batch'),0);
   console.log('ACC04_OPERATIONAL_PAYMENT_BATCH_BROWSER_HTTP_PG_PASS');return {};
  }
  const code='SYN_BROWSER_POLICY';
  await mount(maker);await seen('Prepare rule revision');
  await field('Rule code',code);await field('Version','1');
  await select('Payment direction','Outbound payment');
  await field('Effective from','2026-02-01');await field('Effective through','2026-02-28');
  await select('Debit account',accounts[0].code+' — '+accounts[0].name);
  await select('Credit account',accounts[1].code+' — '+accounts[1].name);
  await call('lose','prepare');await button('Save immutable proposal');
  await seen('The operation was not confirmed.');await seen('Retry identical command');
  let calls=await call('commands');
  const first=calls.find(x=>x.route===pathPrefix+'prepare');
  assert.equal(first?.status,200);const revisionId=first.body.proposal.revisionId;
  assert.equal((await inspect(revisionId)).state,'PREPARED');
  await button('Retry identical command');await seen('Revision '+revisionId+' — PREPARED');
  calls=(await call('commands')).filter(x=>x.route===pathPrefix+'prepare');assert.equal(calls.length,2);assert.deepEqual(calls[0].body,calls[1].body);
  await button('Load exact proposal');await seen('The preparer cannot approve this revision.');
  assert.equal(await call('buttonCount','Approve exact revision'),0);
  await mount(checker);await seen('Review independent proposal');
  await until(async()=>await call('buttonCount','Save immutable proposal')===0,'Checker unexpectedly has prepare control');
  await button('Load rule queue');await seen(code+' / v1');
  const index=await call('queueIndex',code);assert.ok(index>=0,'Exact queued proposal missing');
  await button('Review exact revision',index);await seen('Prepared by: '+maker.user.id);
  await field('Independent approval reference','DISPOSABLE_BROWSER_CHECK');
  await call('lose','approve');await button('Approve exact revision');await seen('The operation was not confirmed.');
  assert.equal((await inspect(revisionId)).state,'APPROVED');
  await button('Retry identical command');await seen('Approved revision '+revisionId);
  calls=(await call('commands')).filter(x=>x.route===pathPrefix+'approve');assert.equal(calls.length,2);assert.equal(calls[0].status,200);assert.equal(calls[1].status,200);assert.deepEqual(calls[0].body,calls[1].body);
  await select('Rule queue','Approved revisions');await button('Load rule queue');await seen(code+' / v1');
  await mount(viewer);await until(async()=>!(await call('text')),'No-rule actor retained sensitive content');
  console.log('ACC01_OPERATIONAL_RULE_BROWSER_HTTP_PG_PASS');
  if(closeReview){
   await send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:temporary});
   const download=async(label,report)=>{
    const expected=closeReview.exports[report];
    await button(label);await seen(report==='BANK_CANDIDATES'?'Exact bank evidence CSV downloaded':'Exact evidence CSV downloaded');
    const actual=await until(async()=>{try{return await readFile(path.join(temporary,expected.filename),'utf8');}catch{return null;}},'Missing actual report CSV: '+report);
    assert.equal(actual,expected.csv);
    const requests=(await call('commands')).filter(x=>x.body.report===report);
    assert.equal(requests.length,1);assert.equal(requests[0].body.expectedReviewPin,expected.reviewPin);assert.equal(requests[0].status,200);
   };
   await mountReview('mountClose',closeReview.actor);await seen('Period-close evidence review');
   await field('GL period ID',closeReview.periodId);await button('Review period evidence');
   await seen('Recorded draft versions: 0 · Superseded: 0 · Latest: 0');await seen('Recorded locked period');await seen('41.03 / 41.03');await seen('Financial close is not authorized');
   await button('Recheck exact evidence');await seen('Exact evidence rechecked');
   const reviewCalls=(await call('commands')).filter(x=>x.route.endsWith('/close/review'));
   assert.equal(reviewCalls.length,2);assert.equal(reviewCalls[0].body.expectedReviewPin,null);assert.equal(reviewCalls[1].body.expectedReviewPin,closeReview.pin);
   if(closeReview.exports){
    await download('Export posted VAT allocation CSV','VAT_POSTED_ALLOCATIONS');await download('Export AP/AR candidate CSV','AP_AR_CANDIDATES');
    await download('Export admitted ledger movement CSV','LEDGER_MOVEMENTS');
    await download('Export recorded opening movement CSV','OPENING_MOVEMENTS');
    await download('Export payment date coverage CSV','PAYMENT_DATE_COVERAGE');
   }
   if(closeReview.allocations){
    const {cmd,pin}=closeReview.allocations;
    await seen('Period payment allocation review');await button('Review payment allocations');
    await seen('Reconciled approved payments: 3 · Held: 0 · Allocations: 4');
    await seen('Current outstanding: 10.00');await seen('Legacy receipt allocation evidence only');
    await button('Recheck exact payment allocations');await seen('Exact allocation evidence rechecked');
    const calls=(await call('commands')).filter(x=>x.route.endsWith('/close/allocations/review'));
    assert.equal(calls.length,2);assert.equal(calls[0].body.expectedHandoffPin,cmd.expectedHandoffPin);assert.equal(calls[1].body.expectedReviewPin,pin);
    if(closeReview.exports){
     await download('Export payment allocation CSV','PAYMENT_ALLOCATIONS');
     await download('Export current AP/AR balance CSV','AP_AR_CURRENT_BALANCES');
     console.log('ACC04_ACC08_ACCOUNTING_CSV_BROWSER_DOWNLOAD_HTTP_PG_PASS');
    }
    console.log('ACC04_ACC08_PERIOD_ALLOCATION_WORKBENCH_BROWSER_HTTP_PG_PASS');
   }
   if(closeReview.bank){
    const {cmd,pin}=closeReview.bank;
    await seen('Monthly bank statement candidate review');
    await typeBankField('Statement reference',cmd.statementReference);await typeBankField('Declared bank account reference',cmd.declaredAccountReference);
    await typeBankField('Opening balance (satang)',cmd.openingSatang);await typeBankField('Closing balance (satang)',cmd.closingSatang);
    await typeBankField('Normalized statement CSV',cmd.bankCsv);await button('Review bank candidates');
    await seen('Exact candidates: 0');await seen('Explicitly select payment candidates');
    for(const [i,id] of cmd.paymentIds.entries()){
     const label=id+' · 2026-01-03 · '+(i===0?'OUTBOUND · 1101 satang · Disposable bank outbound':'INBOUND · 602 satang · Disposable bank inbound')+' · POSTED';
     await click('checkbox',label);
    }
    await button('Review bank candidates');await seen('Exact candidates: 2 · Unresolved statement rows: 1 · Unresolved selected payments: 0');
    await button('Recheck exact bank candidates');await seen('Exact bank candidate evidence rechecked');
    const calls=(await call('commands')).filter(x=>x.route.endsWith('/close/bank/review'));
    assert.equal(calls.length,3);assert.equal(calls[0].body.paymentIds.length,0);assert.equal(calls[1].body.expectedHandoffPin,cmd.expectedHandoffPin);assert.equal(calls[2].body.expectedReviewPin,pin);
    if(closeReview.exports){await download('Export bank candidate reconciliation CSV','BANK_CANDIDATES');console.log('ACC04_ACC08_BANK_OPENING_CSV_BROWSER_DOWNLOAD_HTTP_PG_PASS');}
    console.log('ACC04_BANK_REVIEW_ACC08_CLOSE_BROWSER_HTTP_PG_PASS');
   }
   await mountReview('mountClose',viewer);await until(async()=>!(await call('text')),'Unauthorized close actor retained evidence');
   console.log('ACC08_OPERATIONAL_CLOSE_BROWSER_HTTP_PG_PASS');
  }
  return {revisionId};
 }finally{
  if(ws)ws.close();
  for(const item of pending.values())clearTimeout(item.timer);
  if(child&&child.exitCode===null){child.kill('SIGTERM');for(let i=0;i<30&&child.exitCode===null;i++)await sleep(100);if(child.exitCode===null)child.kill('SIGKILL');}
  if(vite)await vite.close();
  await rm(temporary,{recursive:true,force:true});
 }
}
