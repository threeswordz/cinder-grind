import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){if(context.parentURL?.includes('/accounting/')&&['./ledger-contract','./operational-gl-policy','./operational-invoice-close','./operational-invoice-rule','./operational-invoice-vat'].includes(specifier))return next(specifier+'.ts',context);return next(specifier,context);}});
const {reconcileLedgerCensus,attachOperationalLedgerMovement}=await import('./operational-ledger-census.ts');hook.deregister();
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0'),scope={companyId:id(1),periodId:id(2),from:'2026-01-01',through:'2026-01-31'};
const accounts=[{id:id(3),companyId:scope.companyId,code:'A',name:'Cash',accountType:'ASSET'},{id:id(4),companyId:scope.companyId,code:'B',name:'Liability',accountType:'LIABILITY'},{id:id(5),companyId:scope.companyId,code:'C',name:'Held',accountType:'EXPENSE'}];
const journal=(n,sourceType,value,account=3,sealed=true)=>{const j={id:id(n),...scope,sourceType,postingDate:new Date('2026-01-03Z'),sealedAt:sealed?new Date('2026-01-04Z'):null};return {...j,lines:[{id:id(n+100),companyId:scope.companyId,journalId:j.id,accountId:id(account),side:'DEBIT',amountSatang:value},{id:id(n+101),companyId:scope.companyId,journalId:j.id,accountId:id(4),side:'CREDIT',amountSatang:value}]};};
const p=journal(10,'OPERATIONAL_PAYMENT_APPROVED',9007199254740993n),i=journal(20,'OPERATIONAL_INVOICE_ACCRUAL',7n),h=journal(30,'UNKNOWN_PRIVATE_SOURCE',432100n,5),u=journal(40,'UNKNOWN_UNSEALED',16n,5,false);
const groups=js=>js.flatMap(j=>j.lines.length?j.lines.map(l=>({journalId:j.id,companyId:j.companyId,periodId:j.periodId,postingDate:j.postingDate.toISOString().slice(0,10),sourceType:j.sourceType,sealed:!!j.sealedAt,accountId:l.accountId,side:l.side,lineCount:1,amountSatang:l.amountSatang.toString()})):[{journalId:j.id,companyId:j.companyId,periodId:j.periodId,postingDate:j.postingDate.toISOString().slice(0,10),sourceType:j.sourceType,sealed:!!j.sealedAt,accountId:null,side:null,lineCount:0,amountSatang:'0'}]);
test('independent header/account-side groups reconcile admitted high value movements, privately count other journals',()=>{
 const js=[p,i,h,u],g=groups(js),r=reconcileLedgerCensus(scope,js,accounts,g);
 assert.equal(r.totalDebit,'90071992547410.00');assert.equal(r.totalCredit,r.totalDebit);assert.equal(r.admittedJournalCount,2);assert.equal(r.heldSealedJournalCount,1);assert.equal(r.heldUnsealedJournalCount,1);assert.equal(r.heldLineCount,4);
 assert.ok(!JSON.stringify(r).includes('4321.00'));assert.ok(!r.rows.some(a=>a.accountId===id(5)));
 assert.equal(r.openingBalancesVerified,false);assert.equal(r.fullLedgerComplete,false);assert.equal(r.censusPin,reconcileLedgerCensus(scope,[...js].reverse(),accounts,[...g].reverse()).censusPin);
});
test('omitted, duplicate, wrong-period/date, foreign or changed independent journal groups hold',()=>{
 const js=[p,i],g=groups(js);for(const bad of [g.slice(1),[...g.slice(1),g[1]],[{...g[0],periodId:id(99)},...g.slice(1)],[{...g[0],postingDate:'2026-02-01'},...g.slice(1)],[{...g[0],companyId:id(90)},...g.slice(1)],[{...g[0],lineCount:2},...g.slice(1)],[{...g[0],amountSatang:'9007199254740994'},...g.slice(1)], [...g,{...g[0],journalId:id(99)}]])assert.throws(()=>reconcileLedgerCensus(scope,js,accounts,bad),/HOLD/);
 assert.throws(()=>reconcileLedgerCensus(scope,[{...p,periodId:id(99)}],accounts,groups([p])),/HOLD/);
 assert.throws(()=>reconcileLedgerCensus(scope,[{...p,lines:[{...p.lines[0],companyId:id(99)},p.lines[1]]}],accounts,groups([p])),/HOLD/);
});
test('empty unsealed header is counted, not admitted; repeated same account groups conserve count and sum',()=>{
 const empty={...u,lines:[]},r=reconcileLedgerCensus(scope,[empty],accounts,groups([empty]));assert.equal(r.journalCount,1);assert.equal(r.heldUnsealedJournalCount,1);assert.equal(r.lineCount,0);
 const both={...p,lines:[{...p.lines[0],amountSatang:9007199254740992n},{...p.lines[0],id:id(400),amountSatang:1n},p.lines[1]]};
 const g=groups([p]);g[0].lineCount=2;assert.equal(reconcileLedgerCensus(scope,[both],accounts,g).admittedLineCount,3);
 assert.throws(()=>reconcileLedgerCensus(scope,[{...empty,sealedAt:new Date()}],accounts,groups([{...empty,sealedAt:new Date()}])),/HOLD/);
});
test('close source reconciliation must match independently corroborated movement totals and counts',()=>{
 const r=reconcileLedgerCensus(scope,[p,i,h,u],accounts,groups([p,i,h,u]));
 const close={vatCoverage:{rows:[]},counts:{paymentJournals:1,invoiceJournals:1,otherJournals:2,unsealedJournals:1},paymentMovement:{totalDebit:'90071992547409.93',totalCredit:'90071992547409.93'},invoiceMovement:{totalDebit:'0.07',totalCredit:'0.07'},reviewPin:'a'.repeat(64)};
 assert.notEqual(attachOperationalLedgerMovement(close,r).reviewPin,close.reviewPin);
 assert.throws(()=>attachOperationalLedgerMovement({...close,paymentMovement:{...close.paymentMovement,totalDebit:'0.00'}},r),/HOLD/);
 assert.throws(()=>attachOperationalLedgerMovement({...close,counts:{...close.counts,otherJournals:1}},r),/HOLD/);
});

const {reconcileLatestDraftCensus}=await import('./operational-draft-census.ts');
const {closeReport,settlementReport,reportCommand}=await import('./operational-accounting-report.ts');
test('latest draft census independently reconciles cross-period revisions and protects held details',()=>{
 const d=(n,key,version,periodId,journal=null)=>({id:id(n),companyId:scope.companyId,sourceEventKey:key,version,periodId,journal});
 const ds=[d(801,'PRIVATE_A',1,scope.periodId),d(802,'PRIVATE_A',2,id(901)),d(803,'PRIVATE_B',1,scope.periodId),
  d(804,'PRIVATE_C',1,scope.periodId,{id:id(903),periodId:scope.periodId,sealedAt:new Date()}),
  d(805,'PRIVATE_D',1,scope.periodId,{id:id(904),periodId:scope.periodId,sealedAt:null})];
 const f=d=>({draftId:d.id,companyId:d.companyId,sourceEventKey:d.sourceEventKey,version:d.version,periodId:d.periodId,journalId:d.journal?.id??null,journalPeriodId:d.journal?.periodId??null,sealed:!!d.journal?.sealedAt});
 const facts=ds.slice(1).map(f),r=reconcileLatestDraftCensus(scope.companyId,scope.periodId,ds,facts);
 assert.equal(r.unposted,2);assert.equal(r.pin,reconcileLatestDraftCensus(scope.companyId,scope.periodId,[...ds].reverse(),[...facts].reverse()).pin);
 assert.ok(!JSON.stringify(r).includes('PRIVATE'));
 for(const bad of [facts.slice(1),[...facts.slice(1),facts[1]],[f(ds[0]),...facts.slice(1)],[{...facts[0],companyId:id(99)},...facts.slice(1)],[...facts.slice(0,2),{...facts[2],sealed:false},facts[3]]])assert.throws(()=>reconcileLatestDraftCensus(scope.companyId,scope.periodId,ds,bad),/HOLD/);
 assert.throws(()=>reconcileLatestDraftCensus(scope.companyId,scope.periodId,[...ds.slice(0,1).map(x=>({...x,journal:{id:id(910),periodId:scope.periodId,sealedAt:null}})),...ds.slice(1)],facts),/HOLD/);
});
test('report commands require exact pins; CSV metadata, precision, empty scopes and typed members are deterministic',()=>{
 const cmd={companyId:scope.companyId,periodId:scope.periodId,expectedReviewPin:'a'.repeat(64)};
 assert.equal(reportCommand({...cmd,report:'AP_AR_CANDIDATES'},false).report,'AP_AR_CANDIDATES');
 assert.equal(reportCommand({...cmd,expectedReviewPin:null,report:'AP_AR_CANDIDATES'},false),null);
 assert.equal(reportCommand({...cmd,report:'PAYMENT_ALLOCATIONS'},false),null);
 const base={scope,reviewPin:cmd.expectedReviewPin,invoiceCensus:{rows:[],censusPin:'b'.repeat(64)}};
 const empty=closeReport(base,'AP_AR_CANDIDATES');assert.equal(empty.rowCount,1);assert.match(empty.csv,/"EMPTY"/);
 const item={kind:'AP',invoiceId:id(51),projectId:id(52),invoiceDate:'2026-01-01',gross:'90071992547409.93',status:'UNPOSTED_CANDIDATE',journalId:null,journalPeriodId:null};
 const report=closeReport({...base,invoiceCensus:{...base.invoiceCensus,rows:[item]}},'AP_AR_CANDIDATES');
 assert.match(report.csv,/"90071992547409.93"/);assert.match(report.csv,/CURRENT_CANDIDATES_NOT_RECOGNITION_OR_PERIOD_END/);
 assert.deepEqual(report,closeReport({...base,invoiceCensus:{...base.invoiceCensus,rows:[item]}},'AP_AR_CANDIDATES'));
 assert.throws(()=>closeReport({...base,invoiceCensus:{...base.invoiceCensus,rows:[{...item,status:'=HYPERLINK("bad")'}]}},'AP_AR_CANDIDATES'),/CELL_INVALID/);
 const s={scope:{...scope,projectId:id(52)},reviewPin:cmd.expectedReviewPin,handoffPin:'c'.repeat(64),payments:[{kind:'AP',direction:'OUTBOUND',date:'2026-01-02',paymentId:id(53),journalState:'NOT_POSTED',journalId:null,status:'RECONCILED',heldReason:null,amount:'0.03',sourcePin:'d'.repeat(64),allocations:[{allocationId:id(54),invoiceId:id(51),amount:'0.03'}]}]};
 const payment=settlementReport(s,'PAYMENT_ALLOCATIONS');assert.equal(payment.rowCount,2);
 const [,header,member]=payment.csv.split('\r\n');assert.match(header,/"PAYMENT"/);assert.match(member,/"ALLOCATION"/);
 assert.equal((member.match(/"0.03"/g)??[]).length,1);assert.match(payment.csv,/NOT_BANK_CLEARED/);
});

const {reconcileDraftHistory}=await import('./operational-draft-census.ts');
const {bankReport}=await import('./operational-accounting-report.ts');
test('full draft history reconciles every selected revision and latest classification across periods',()=>{
 const other=id(990),d=(n,key,version,periodId,journal=null)=>({id:id(n),companyId:scope.companyId,sourceEventKey:key,version,periodId,journal});
 const ds=[d(810,'PRIVATE_MOVE',1,scope.periodId),d(811,'PRIVATE_MOVE',2,other),d(812,'PRIVATE_UNLINKED',1,scope.periodId),d(813,'PRIVATE_SEALED',1,scope.periodId,{id:id(816),periodId:scope.periodId,sealedAt:new Date()}),d(814,'PRIVATE_UNSEALED',1,scope.periodId,{id:id(817),periodId:scope.periodId,sealedAt:null})];
 const facts=ds.map((d,i)=>({draftId:d.id,companyId:d.companyId,sourceEventKey:d.sourceEventKey,version:d.version,periodId:d.periodId,journalId:d.journal?.id??null,journalPeriodId:d.journal?.periodId??null,sealed:!!d.journal?.sealedAt,latest:i!==0}));
 const r=reconcileDraftHistory(scope.companyId,scope.periodId,ds,facts);
 assert.deepEqual([r.selectedVersions,r.supersededSelected,r.latestSelected,r.latestUnlinked,r.latestUnsealed,r.latestSealed,r.unposted],[4,1,3,1,1,1,2]);
 assert.equal(reconcileDraftHistory(scope.companyId,other,ds,facts).unposted,1);
 assert.equal(r.censusPin,reconcileDraftHistory(scope.companyId,scope.periodId,[...ds].reverse(),[...facts].reverse()).censusPin);
 assert.ok(!JSON.stringify(r).includes('PRIVATE'));
 for(const bad of [facts.slice(1),[facts[1],...facts.slice(1)],[{...facts[0],latest:true},...facts.slice(1)],[{...facts[0],periodId:other},...facts.slice(1)],[{...facts[0],version:4},...facts.slice(1)]])assert.throws(()=>reconcileDraftHistory(scope.companyId,scope.periodId,ds,bad),/HOLD/);
});
test('bank CSV separates statement and payment populations, signed exact control totals and held flags',()=>{
 const cmd={companyId:scope.companyId,periodId:scope.periodId,expectedReviewPin:'a'.repeat(64),report:'BANK_CANDIDATES'};
 assert.equal(reportCommand(cmd,'bank').report,'BANK_CANDIDATES');
 assert.equal(reportCommand(cmd,true),null);assert.equal(reportCommand({...cmd,expectedReviewPin:null},'bank'),null);
 const b={scope:{...scope,projectId:id(52)},reviewPin:cmd.expectedReviewPin,statementPin:'b'.repeat(64),handoffPin:'c'.repeat(64),openingSatang:'9007199254740993',closingSatang:'9007199254740990',totals:{statement:{count:1,inflowSatang:'0',outflowSatang:'3',netSatang:'-3'}},bankRows:[{id:'B1',date:scope.from,direction:'OUTBOUND',satang:'3',reference:'=PRIVATE'}],payments:[{paymentId:id(81),date:scope.from,direction:'OUTBOUND',satang:'3',state:'POSTED',selected:true},{paymentId:id(82),date:scope.from,direction:'INBOUND',satang:'2',state:'NOT_POSTED',selected:false}],matches:[{bankId:'B1',paymentId:id(81)}],bankUnresolved:[],paymentUnresolved:[]};
 const r=bankReport(b);assert.equal(r.rowCount,6);assert.match(r.csv,/"-3"/);assert.match(r.csv,/"9007199254740993"/);assert.match(r.csv,/"NOT_SELECTED"/);assert.match(r.csv,/NOT_ACTUAL_RECONCILIATION/);assert.ok(!r.csv.includes('PRIVATE'));
 const [, ...rows]=r.csv.trimEnd().split('\r\n');const header=r.csv.split('\r\n')[0].split(',');const field=(line,key)=>line.split(',')[header.indexOf('"'+key+'"')];
 const statement=rows.find(x=>x.includes('"STATEMENT"')),pay=rows.find(x=>x.includes('"PAYMENT"')&&x.includes(id(81)));
 assert.equal(field(statement,'statement_amount_satang'),'"3"');assert.equal(field(statement,'payment_amount_satang'),'""');
 assert.equal(field(pay,'payment_amount_satang'),'"3"');assert.equal(field(pay,'statement_amount_satang'),'""');
 assert.throws(()=>bankReport({...b,openingSatang:'-1+1'}),/CELL_INVALID/);
 assert.throws(()=>bankReport({...b,bankRows:[{...b.bankRows[0],id:'=HYPERLINK("bad")'}],matches:[{bankId:'=HYPERLINK("bad")',paymentId:id(81)}]}),/CELL_INVALID/);
 assert.throws(()=>bankReport({...b,matches:[]}),/ROWS_INVALID/);
});
test('opening report distinguishes prior period gross, recorded net opening, selected movement and recorded ending',()=>{
 const v={priorDebit:'90071992547409.93',priorCredit:'0.00',openingDebit:'90071992547409.93',openingCredit:'0.00',periodDebit:'0.00',periodCredit:'0.01',endingDebit:'90071992547409.92',endingCredit:'0.00'};
 const openingReconciliation={...v,openingPin:'c'.repeat(64),priorPeriodCount:1,priorJournalCount:1,heldJournalCount:0,unpostedPayments:0,unpostedDrafts:0,openPeriods:0,gapWindows:1,periods:[{periodId:id(90),from:'2025-12-01',through:'2025-12-31',recordedLocked:true,debit:'90071992547409.93',credit:'90071992547409.93',journalCount:1,admittedJournalCount:1,heldJournalCount:0,unpostedPayments:0,unpostedDrafts:0,reviewPin:'d'.repeat(64)}],rows:[{...v,accountId:id(3),accountType:'ASSET',code:'=PRIVATE',name:'Private'}]};
 const r=closeReport({scope,reviewPin:'a'.repeat(64),openingReconciliation},'OPENING_MOVEMENTS');
 assert.match(r.csv,/NOT_VERIFIED_OPENING_OR_CLOSING_BALANCES/);assert.match(r.csv,/"90071992547409.92"/);assert.match(r.csv,/"PRIOR_PERIOD_COUNT"/);
 assert.ok(!r.csv.includes('PRIVATE'));assert.equal(r.rowCount,15);
});
