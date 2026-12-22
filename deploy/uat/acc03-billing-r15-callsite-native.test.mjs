// ACC03 R15 affected compiled-service regression. Fresh owned PG17.11 only; no retained data.
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {isIP} from 'node:net';
import {createRequire} from 'node:module';
import {reconcileSyntheticTaxLedgerEvidence,reconcileSyntheticTaxPeriodControls} from './tax-source-binding.mjs';

const permissionCodes=['finance.client_billing.confirm','finance.client_invoice.view','documents.document.view','budget.cost.full_view','finance.ar.view'];
function fixtureTarget(env){
 const identity=env.ACC03_FIXTURE_IDENTITY,address=env.ACC03_FIXTURE_PODMAN_ADDR??'127.0.0.1';
 assert.ok(env.NODE_ENV==='test'&&env.ACC03_NATIVE_TEST==='YES'&&typeof identity==='string'&&/^[a-f0-9]{32}$/.test(identity),'ACC03_DISPOSABLE_FIXTURE_REQUIRED');
 assert.ok(env.DATABASE_URL&&env.DATABASE_URL===env.ACC03_FIXTURE_DATABASE_URL&&!env.DIRECT_URL&&!env.XP_MIGRATION_DATABASE_URL,'ACC03_FIXTURE_URL_REQUIRED');
 const url=new URL(env.DATABASE_URL);
 assert.ok(url.protocol==='postgresql:'&&url.hostname==='127.0.0.1'&&url.port&&url.username&&url.password&&url.pathname===(env.ACC03_R16_CONSUMER_TEST==='YES'?'/erp_billing_r16_':'/erp_billing_r15_')+identity&&!url.hash&&['','?schema=public'].includes(url.search),'ACC03_FIXTURE_URL_INVALID');
 assert.ok(address==='127.0.0.1'||isIP(address)===4&&/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(address),'ACC03_FIXTURE_ADDRESS_INVALID');
 return {identity,address,db:url.pathname.slice(1)};
}
const invalid=(code)=>error=>error?.getResponse?.()?.code===code;
const date=value=>new Date(value+'T00:00:00.000Z');
// R16 only: exercise consumer seams with the same real compiled services and
// fresh isolated fixture. Do not rerun the accepted R15 scenario in this mode.
async function verifyConsumerIntegrity({db,f,require,access,audit,confirmation,issuance}){
 const {ClientInvoiceService}=require('./dist/finance/client-invoice.service.js');
 const {PaymentService}=require('./dist/finance/payment.service.js');
 const {ApprovalService}=require('./dist/approval/approval.service.js');
 const {NumberSequenceService}=require('./dist/administration/number-sequence.service.js');
 const {Prisma}=require('@prisma/client');
 const {readSyntheticTaxSource}=require('./dist/accounting/acc05-synthetic-tax-source.js');
 const ar=new ClientInvoiceService(db,access,new ApprovalService(db),audit,new NumberSequenceService(db));
 const payments=new PaymentService(db,access,new ApprovalService(db),audit,new NumberSequenceService(db));
 const context={auth:f.auth},issuerContext={auth:f.issuerAuth};
 const selection={projectId:f.project.id,invoiceId:f.invoice.id,sourceDocumentIds:[f.doc.id]};
 const confirm=async()=>confirmation.confirm(context,{...selection,expectedSnapshotHash:(await confirmation.preview(context,selection)).snapshotHash,requestKey:randomUUID()});
 const duplicate=async pin=>{
  const a=await db.auditLog.findFirstOrThrow({where:{companyId:f.company.id,entityId:f.invoice.id,action:'BILLING_CONFIRMATION_EVIDENCE',newValues:{path:['confirmationId'],equals:pin.id}}});
  await db.auditLog.create({data:{companyId:a.companyId,entityId:a.entityId,entityType:a.entityType,action:a.action,actorUserId:a.actorUserId,newValues:a.newValues}});
 };
 const old=await confirm();
 await db.clientInvoiceItem.update({where:{id:f.item.id},data:{amount:'90071992547409.94'}});
 const selected=await confirm();
 await issuance.issue(issuerContext,{projectId:f.project.id,invoiceId:f.invoice.id,confirmationId:selected.id,expectedSnapshotHash:selected.snapshotHash,requestKey:randomUUID()});
 // Non-selected historical duplicate must not hold the selected issuance.
 await duplicate(old);
 const balances=await ar.accountsReceivable(f.auth,f.project.id);
 assert.equal(balances.length,1);assert.equal(balances[0].id,f.invoice.id);
 assert.equal(balances[0].outstandingAmount.toFixed(2),'90071992547409.94');
 const csv=(await ar.exportAccountsReceivable(context,f.project.id)).toString('utf8');
 assert.ok(csv.includes('90071992547409.94,0.00,90071992547409.94'));
 assert.ok(!csv.includes(selected.snapshotHash));
 assert.equal((await payments.options(f.auth,f.project.id)).clientInvoices[0].id,f.invoice.id);
 // The operational accrual source must read the real confirmed issuance,
 // not legacy invoice approval or any inferred accounting rule. Grant the
 // preview capability only inside this fresh owned disposable database.
 const {OperationalInvoiceAccrualService}=require('./dist/accounting/operational-invoice-accrual.service.js');
 const previewPermission=await db.permission.create({data:{permissionCode:'accounting.operational.preview',moduleCode:'SYNTHETIC_ACCOUNTING'}});
 const readerRole=await db.role.findFirstOrThrow({where:{companyId:f.company.id,roleCode:'MANAGEMENT'}});
 await db.rolePermission.create({data:{roleId:readerRole.id,permissionId:previewPermission.id}});
 const accrualAuth={...f.auth,permissions:[...f.auth.permissions,previewPermission.permissionCode]};
 const debit=await db.glAccount.create({data:{companyId:f.company.id,code:'SYN-AR-REVIEW',name:'Proposed receivable',accountType:'ASSET'}});
 const credit=await db.glAccount.create({data:{companyId:f.company.id,code:'SYN-REVENUE-REVIEW',name:'Proposed revenue',accountType:'REVENUE'}});
 const period=await db.glPeriod.create({data:{companyId:f.company.id,startDate:date('2026-12-01'),endDate:date('2026-12-31')}});
 const accrual=new OperationalInvoiceAccrualService(db,access);
 const accrualCommand={companyId:f.company.id,projectId:f.project.id,invoiceId:f.invoice.id,kind:'AR',periodId:period.id,
  proposedPostingDate:'2026-12-03',debitAccountId:debit.id,creditAccountId:credit.id};
 const accrualReview=await accrual.preview(accrualAuth,accrualCommand);
 assert.equal(accrualReview.invoiceTotal,'90071992547409.94');assert.equal(accrualReview.sourceAuthorization,'AR_CONFIRMED_ISSUANCE');
 assert.equal(accrualReview.totalDebit,accrualReview.totalCredit);assert.equal(accrualReview.journalPosted,false);
 assert.deepEqual(await accrual.recheck(accrualAuth,accrualCommand,accrualReview.reviewPin),accrualReview);
 await assert.rejects(accrual.preview(f.auth,accrualCommand),/ACC_EXPANSION_READ_DENIED/);
 await assert.rejects(accrual.preview(accrualAuth,{...accrualCommand,projectId:f.unassigned.id}),invalid('PROJECT_ACCESS_DENIED'));
 assert.equal(await db.glJournal.count(),0);
 console.log('ACC03_OPERATIONAL_AR_ACCRUAL_REVIEW_NATIVE_PASS');
 const taxSelection={fixture:'DISPOSABLE_TAX_SOURCE_ONLY',companyId:f.company.id,projectId:f.project.id,
  sourceKind:'CLIENT_INVOICE',sourceId:f.invoice.id};
 const readTax=()=>readSyntheticTaxSource(db,access,f.auth,taxSelection);
 const tax=await readTax();
 assert.equal(tax.sourceState,'ISSUED');
 assert.equal(tax.recordedAmount,'90071992547409.94');
 assert.equal(tax.recordedDate,'2026-12-03');
 assert.equal(tax.sourceIssuanceCorroborated,true);
 assert.equal(tax.sourceApprovalCorroborated,false);
 assert.equal(tax.taxPointEstablished,false);
 assert.equal(tax.postingAuthorized,false);
 assert.match(tax.sourceRevisionId,/^[a-f0-9]{64}$/);
 assert.deepEqual(await readTax(),tax);
 await assert.rejects(readSyntheticTaxSource(db,access,f.auth,{...taxSelection,companyId:randomUUID()}),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
 const taxScope={fixture:'DISPOSABLE_TAX_EVIDENCE_ONLY',companyId:f.company.id};
 const taxRule={id:'fixture-output-rule',companyId:f.company.id,component:'OUTPUT_VAT',
  sourceKind:'CLIENT_INVOICE',version:1,from:'2026-12-01',to:'2026-12-31',
  evidenceReference:'DISPOSABLE_RULE_FIXTURE_ONLY'};
 const taxFact={companyId:f.company.id,projectId:f.project.id,sourceKind:'CLIENT_INVOICE',
  sourceId:f.invoice.id,sourceRevisionId:tax.sourceRevisionId,sourceState:'ISSUED',currencyCode:'THB',
  component:'OUTPUT_VAT',ruleId:taxRule.id,documentEvidenceId:f.doc.id,fixtureDate:'2026-12-03',
  base:'90071992547409.00',componentAmount:'0.94',gross:'90071992547409.94',net:null,correctionOf:null,
  expectedRecordedAmount:tax.recordedAmount,expectedRecordedDate:tax.recordedDate,expectedDirection:null};
 const taxLine={companyId:f.company.id,projectId:f.project.id,entryId:randomUUID(),sourceKind:'CLIENT_INVOICE',
  sourceId:f.invoice.id,sourceRevisionId:tax.sourceRevisionId,component:'OUTPUT_VAT',ruleId:taxRule.id,
  documentEvidenceId:f.doc.id,currencyCode:'THB',componentAmount:'0.94'};
 const taxLedger={fixture:'DISPOSABLE_TAX_LEDGER_ONLY',companyId:f.company.id,lines:[taxLine]};
 const taxReview=reconcileSyntheticTaxLedgerEvidence(taxScope,[taxRule],[await readTax()],[taxFact],taxLedger);
 assert.equal(taxReview.matchedLineCount,1);
 assert.equal(taxReview.totals.OUTPUT_VAT.componentSatang,'94');
 assert.equal(taxReview.journalPosted,false);
 assert.deepEqual(reconcileSyntheticTaxLedgerEvidence(
  taxScope,[taxRule],[await readTax()],[taxFact],taxLedger,taxReview.reviewPin),taxReview);
 assert.throws(()=>reconcileSyntheticTaxLedgerEvidence(taxScope,[taxRule],[tax],[taxFact],
  {...taxLedger,lines:[{...taxLine,projectId:randomUUID()}]},taxReview.reviewPin),/ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
 const taxControls={fixture:'DISPOSABLE_TAX_PERIOD_CONTROL_ONLY',companyId:f.company.id,rows:[{
  fixtureMonth:'2026-12',projectId:f.project.id,component:'OUTPUT_VAT',count:1,
  baseSatang:'9007199254740900',componentSatang:'94',grossSatang:'9007199254740994',
 }]};
 const controlledTax=reconcileSyntheticTaxPeriodControls(taxScope,[taxRule],[await readTax()],[taxFact],taxLedger,taxControls);
 assert.equal(controlledTax.controlCount,1); assert.equal(controlledTax.filingAuthorized,false);
 assert.deepEqual(reconcileSyntheticTaxPeriodControls(taxScope,[taxRule],[await readTax()],[taxFact],taxLedger,
  taxControls,controlledTax.reviewPin),controlledTax);
 assert.throws(()=>reconcileSyntheticTaxPeriodControls(taxScope,[taxRule],[tax],[taxFact],taxLedger,
  {...taxControls,rows:[{...taxControls.rows[0],fixtureMonth:'2026-11'}]}),/ACC05_SYNTHETIC_SOURCE_BINDING_HOLD/);
 const draft=async n=>db.payment.create({data:{
  companyId:f.company.id,projectId:f.project.id,customerId:f.customer.id,paymentDirection:'INBOUND',
  paymentNumber:'PAY2612-'+String(n).padStart(3,'0'),paymentDate:date('2026-12-03'),
  currencyCode:'THB',amount:'1.00',createKey:randomUUID(),createPayloadHash:'e'.repeat(64),createdByUserId:f.issuerAuth.userId
 }});
 const p=await draft(1),other=await draft(2);
 await db.$transaction(async tx=>{
  await payments.assertTargetCapacity(tx,p,'CLIENT_INVOICE',f.invoice.id,new Prisma.Decimal('1.00'));
  await tx.clientReceiptAllocation.create({data:{paymentId:p.id,clientInvoiceId:f.invoice.id,allocatedAmount:'1.00'}});
 },{isolationLevel:'Serializable'});
 // Corrupt only the selected confirmation audit. Issuance audit stays exact.
 await duplicate(selected);
 assert.equal(await db.auditLog.count({where:{companyId:f.company.id,entityId:f.invoice.id,action:'BILLING_ISSUED'}}),1);
 const exportCount=()=>db.auditLog.count({where:{companyId:f.company.id,entityId:f.project.id,action:'EXPORT_ACCOUNTS_RECEIVABLE'}});
 const beforeExports=await exportCount();
 await assert.rejects(ar.accountsReceivable(f.auth,f.project.id),invalid('AR_ISSUANCE_INTEGRITY_HOLD'));
 await assert.rejects(readTax(),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
 await assert.rejects(accrual.recheck(accrualAuth,accrualCommand,accrualReview.reviewPin),/OPERATIONAL_INVOICE_ACCRUAL_HOLD/);
 await assert.rejects(ar.exportAccountsReceivable(context,f.project.id),invalid('AR_ISSUANCE_INTEGRITY_HOLD'));
 assert.equal(await exportCount(),beforeExports);
 await assert.rejects(payments.options(f.auth,f.project.id),invalid('PAYMENT_CLIENT_TARGET_INVALID'));
 await assert.rejects(db.$transaction(tx=>payments.assertTargetCapacity(tx,other,'CLIENT_INVOICE',f.invoice.id,new Prisma.Decimal('1.00')),{isolationLevel:'Serializable'}),invalid('PAYMENT_CLIENT_TARGET_INVALID'));
 await assert.rejects(db.$transaction(tx=>payments.assertAllAllocationsValid(tx,p),{isolationLevel:'Serializable'}),invalid('PAYMENT_CLIENT_TARGET_INVALID'));
 const sqlDenied=e=>String(e?.message).includes('PAYMENT_CLIENT_TARGET_INVALID');
 await assert.rejects(db.clientReceiptAllocation.create({data:{paymentId:other.id,clientInvoiceId:f.invoice.id,allocatedAmount:'1.00'}}),sqlDenied);
 await assert.rejects(db.payment.update({where:{id:p.id},data:{state:'SUBMITTED'}}),sqlDenied);
 assert.equal(await db.clientReceiptAllocation.count(),1);
 assert.equal((await db.payment.findUniqueOrThrow({where:{id:p.id}})).state,'DRAFT');
 assert.equal((await db.payment.findUniqueOrThrow({where:{id:other.id}})).state,'DRAFT');
 assert.equal(await db.glJournal.count(),0);
 console.log('ACC03_R16_CONSUMER_NATIVE_PASS: selected confirmation corruption holds AR, export, payment options, capacity and SQL receipt guards');
}

const consumerMode=process.env.ACC03_R16_CONSUMER_TEST==='YES';
test(consumerMode?'ACC03 R16 selected confirmation consumer integrity':'ACC03 R15 actual service call sites: audit integrity, rollback and historical replay',async()=>{
 const target=fixtureTarget(process.env);
 const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
 require('reflect-metadata');
 const {PrismaService}=require('./dist/prisma/prisma.service.js');
 const {AuditService}=require('./dist/audit/audit.service.js');
 const {AuthorizationService}=require('./dist/authorization/authorization.service.js');
 const {ProjectScopeService}=require('./dist/authorization/project-scope.service.js');
 const {ProjectAccessService}=require('./dist/projects/project-access.service.js');
 const {ClientBillingConfirmationService}=require('./dist/finance/client-billing-confirmation.service.js');
 const db=new PrismaService();
 try{
  await db.$connect();
  const proof=await db.$queryRaw`SELECT current_database() AS db,host(inet_server_addr()) AS address,
    current_setting('acc03_fixture.identity',true) AS identity,current_setting('acc03_fixture.podman_addr',true) AS pinned,
    current_setting('server_version_num') AS version`;
  assert.equal(proof.length,1);assert.equal(proof[0].db,target.db);assert.equal(proof[0].identity,target.identity);
  assert.equal(proof[0].address,target.address);assert.equal(proof[0].version,'170011');
  if(target.address!=='127.0.0.1')assert.equal(proof[0].pinned,target.address);
  assert.equal(await db.company.count(),0,'FRESH_OWNED_DATABASE_REQUIRED');
  assert.equal(await db.user.count(),0,'FRESH_OWNED_DATABASE_REQUIRED');
  assert.equal(await db.clientBillingConfirmation.count(),0);
  assert.equal(await db.clientBillingIssuance.count(),0);
  const f=await db.$transaction(async tx=>{
   const company=await tx.company.create({data:{companyCode:'SYN_ACC03',companyName:'Synthetic ACC03 fixture'}});
   const foreign=await tx.company.create({data:{companyCode:'SYN_ACC03_FOREIGN',companyName:'Synthetic foreign fixture'}});
   const employee=await tx.employee.create({data:{companyId:company.id,employeeCode:'BEN',employeeName:'Synthetic management'}});
   const user=await tx.user.create({data:{companyId:company.id,employeeId:employee.id,email:'acc03-ben@example.invalid',displayName:'Synthetic management actor',passwordHash:'synthetic-not-a-login'}});
   const role=await tx.role.create({data:{companyId:company.id,roleCode:'MANAGEMENT',roleName:'Synthetic management'}});
   for(const permissionCode of permissionCodes){
    const permission=await tx.permission.findUniqueOrThrow({where:{permissionCode}});
    await tx.rolePermission.create({data:{roleId:role.id,permissionId:permission.id}});
   }
   await tx.userRole.create({data:{companyId:company.id,userId:user.id,roleId:role.id}});
   const csrfTokenHash=randomBytes(32).toString('hex');
   const session=await tx.userSession.create({data:{userId:user.id,tokenHash:randomBytes(32).toString('hex'),csrfTokenHash,expiresAt:new Date(Date.now()+300000)}});
   const auth={sessionId:session.id,userId:user.id,companyId:company.id,email:user.email,displayName:user.displayName,roleCodes:['MANAGEMENT'],permissions:[...permissionCodes],csrfTokenHash};
   const customer=await tx.customer.create({data:{companyId:company.id,customerCode:'SYN_C',customerName:'Synthetic customer'}});
   const pData={companyId:company.id,customerId:customer.id,contractValue:'90071992547409.93',plannedStartDate:date('2026-01-01'),plannedCompletionDate:date('2026-12-31')};
   const project=await tx.project.create({data:{...pData,projectCode:'SYN_P',projectName:'Synthetic project'}});
   const unassigned=await tx.project.create({data:{...pData,projectCode:'SYN_P2',projectName:'Synthetic unassigned project'}});
   await tx.projectMember.create({data:{projectId:project.id,employeeId:employee.id,projectRole:'Synthetic manager'}});
   const docType=await tx.documentType.create({data:{companyId:company.id,documentTypeCode:'SYN_BILL',documentTypeName:'Synthetic billing source metadata'}});
   const foreignType=await tx.documentType.create({data:{companyId:foreign.id,documentTypeCode:'SYN_BILL',documentTypeName:'Synthetic foreign metadata'}});
   const makeDoc=async(cid,tid,pid)=>{
    const d=await tx.document.create({data:{companyId:cid,documentTypeId:tid,fileName:'synthetic-metadata.pdf',storageProvider:'LOCAL',storageKey:randomUUID(),mimeType:'application/pdf',fileSizeBytes:12,uploadedByUserId:user.id,checksum:'a'.repeat(64)}});
    if(pid)await tx.documentLink.create({data:{documentId:d.id,entityType:'PROJECT',entityId:pid,linkedByUserId:user.id}});
    return d;
   };
   const doc=await makeDoc(company.id,docType.id,project.id),other=await makeDoc(company.id,docType.id,unassigned.id);
   // Foreign document ID is represented by a valid independently owned row;
   // use its own Company actor rather than a malformed uploader association.
   const fe=await tx.employee.create({data:{companyId:foreign.id,employeeCode:'F',employeeName:'Synthetic foreign employee'}});
   const fu=await tx.user.create({data:{companyId:foreign.id,employeeId:fe.id,email:'acc03-foreign@example.invalid',displayName:'Synthetic foreign actor',passwordHash:'synthetic-not-a-login'}});
   const foreignDoc=await tx.document.create({data:{companyId:foreign.id,documentTypeId:foreignType.id,fileName:'foreign-synthetic.pdf',storageProvider:'LOCAL',storageKey:randomUUID(),mimeType:'application/pdf',fileSizeBytes:12,uploadedByUserId:fu.id,checksum:'b'.repeat(64)}});
   const invoice=await tx.clientInvoice.create({data:{companyId:company.id,projectId:project.id,customerId:customer.id,clientInvoiceNumber:'CI2612-001',invoiceDate:date('2026-12-03'),dueDate:date('2026-12-31'),currencyCode:'THB',createKey:randomUUID(),createPayloadHash:'c'.repeat(64),createdByUserId:user.id}});
   const item=await tx.clientInvoiceItem.create({data:{companyId:company.id,projectId:project.id,clientInvoiceId:invoice.id,lineNo:1,description:'Synthetic confirmed progress',amount:'90071992547409.93'}});
   const issuerEmployee=await tx.employee.create({data:{companyId:company.id,employeeCode:'PORN',employeeName:'Synthetic Finance Officer'}});
   const issuerUser=await tx.user.create({data:{companyId:company.id,employeeId:issuerEmployee.id,email:'acc03-porn@example.invalid',displayName:'Synthetic Finance Officer',passwordHash:'synthetic-not-a-login'}});
   const issuerRole=await tx.role.create({data:{companyId:company.id,roleCode:'FINANCE_OFFICER',roleName:'Synthetic Finance Officer'}});
   const issuePermissions=['finance.client_billing.issue','finance.client_invoice.view'];
   if(consumerMode)issuePermissions.push('finance.payment.create');
   for(const permissionCode of issuePermissions){
    const permission=await tx.permission.findUniqueOrThrow({where:{permissionCode}});
    await tx.rolePermission.create({data:{roleId:issuerRole.id,permissionId:permission.id}});
   }
   await tx.userRole.create({data:{companyId:company.id,userId:issuerUser.id,roleId:issuerRole.id}});
   await tx.projectMember.create({data:{projectId:project.id,employeeId:issuerEmployee.id,projectRole:'Synthetic finance officer'}});
   const issuerCsrf=randomBytes(32).toString('hex');
   const issuerSession=await tx.userSession.create({data:{userId:issuerUser.id,tokenHash:randomBytes(32).toString('hex'),csrfTokenHash:issuerCsrf,expiresAt:new Date(Date.now()+300000)}});
   const issuerAuth={sessionId:issuerSession.id,userId:issuerUser.id,companyId:company.id,email:issuerUser.email,displayName:issuerUser.displayName,roleCodes:['FINANCE_OFFICER'],permissions:issuePermissions,csrfTokenHash:issuerCsrf};
   return {auth,issuerAuth,company,project,unassigned,invoice,item,doc,other,foreignDoc,customer};
  });
  const {ClientBillingIssuanceService}=require('./dist/finance/client-billing-issuance.service.js');
  const access=new ProjectAccessService(db,new ProjectScopeService(new AuthorizationService()));
  const audit=new AuditService(db);
  const confirmation=new ClientBillingConfirmationService(db,access,audit);
  const issuance=new ClientBillingIssuanceService(db,access,audit);
  if(consumerMode){await verifyConsumerIntegrity({db,f,require,access,audit,confirmation,issuance});return;}
  const noAudit={async record(){}};
  const brokenConfirmation=new ClientBillingConfirmationService(db,access,noAudit);
  const brokenIssuance=new ClientBillingIssuanceService(db,access,noAudit);
  const context={auth:f.auth},issuerContext={auth:f.issuerAuth};
  const selection={projectId:f.project.id,invoiceId:f.invoice.id,sourceDocumentIds:[f.doc.id]};
  const confirmRequest=async()=>({...selection,expectedSnapshotHash:(await confirmation.preview(context,selection)).snapshotHash,requestKey:randomUUID()});
  const issueRequest=pin=>({projectId:f.project.id,invoiceId:f.invoice.id,confirmationId:pin.id,expectedSnapshotHash:pin.snapshotHash,requestKey:randomUUID()});
  const state=async()=>({
    confirmations:await db.clientBillingConfirmation.count(),
    issuances:await db.clientBillingIssuance.count(),
    audits:await db.auditLog.count({where:{companyId:f.company.id,entityType:'CLIENT_INVOICE',entityId:f.invoice.id}}),
    invoice:await db.clientInvoice.findUniqueOrThrow({where:{id:f.invoice.id},select:{state:true,approvalInstanceId:true}}),
    allocations:await db.clientReceiptAllocation.count(),journals:await db.glJournal.count()
  });
  const denyUnchanged=async(fn,code)=>{
    const before=await state();
    await assert.rejects(fn,invalid(code));
    assert.deepEqual(await state(),before);
  };
  const request1=await confirmRequest();
  // The insert must roll back if the same-transaction audit is missing.
  await denyUnchanged(()=>brokenConfirmation.confirm(context,request1),'CLIENT_BILLING_CONFIRMATION_AUDIT_INVALID');
  const oldPin=await confirmation.confirm(context,request1);
  assert.deepEqual(await confirmation.confirm(context,request1),oldPin);
  await db.clientInvoiceItem.update({where:{id:f.item.id},data:{amount:'90071992547409.94'}});
  const request2=await confirmRequest();
  const newPin=await confirmation.confirm(context,request2);
  assert.notEqual(oldPin.snapshotHash,newPin.snapshotHash);
  assert.deepEqual(await confirmation.confirm(context,request1),oldPin);
  assert.deepEqual(await confirmation.confirm(context,request2),newPin);
  // A duplicate historical audit must invalidate only its own confirmation pin.
  const duplicate=async pin=>{
    const a=await db.auditLog.findFirstOrThrow({where:{companyId:f.company.id,entityId:f.invoice.id,action:'BILLING_CONFIRMATION_EVIDENCE',newValues:{path:['confirmationId'],equals:pin.id}}});
    await db.auditLog.create({data:{companyId:a.companyId,entityId:a.entityId,entityType:a.entityType,action:a.action,actorUserId:a.actorUserId,newValues:a.newValues}});
  };
  await duplicate(oldPin);
  await denyUnchanged(()=>confirmation.confirm(context,request1),'CLIENT_BILLING_CONFIRMATION_AUDIT_INVALID');
  assert.deepEqual(await confirmation.confirm(context,request2),newPin);
  await db.clientInvoiceItem.update({where:{id:f.item.id},data:{amount:'90071992547409.95'}});
  const badRequest=await confirmRequest(),badPin=await confirmation.confirm(context,badRequest);
  await duplicate(badPin);
  await denyUnchanged(()=>issuance.issue(issuerContext,issueRequest(badPin)),'CLIENT_BILLING_CONFIRMATION_AUDIT_INVALID');
  await db.clientInvoiceItem.update({where:{id:f.item.id},data:{amount:'90071992547409.96'}});
  const finalRequest=await confirmRequest(),finalPin=await confirmation.confirm(context,finalRequest);
  const req=issueRequest(finalPin);
  // Issuance insert plus trigger transition must roll back if issuance audit is absent.
  await denyUnchanged(()=>brokenIssuance.issue(issuerContext,req),'CLIENT_BILLING_ISSUANCE_AUDIT_INVALID');
  const issued=await issuance.issue(issuerContext,req);
  assert.deepEqual(await issuance.issue(issuerContext,req),issued);
  assert.equal((await state()).invoice.state,'ISSUED');
  assert.equal((await state()).invoice.approvalInstanceId,null);
  assert.equal((await state()).issuances,1);
  await denyUnchanged(()=>issuance.issue(issuerContext,{...req,projectId:f.unassigned.id}),'PROJECT_ACCESS_DENIED');
  await denyUnchanged(()=>issuance.issue(context,req),'CLIENT_BILLING_ISSUANCE_DENIED');
  // The selected pin, not other historical pins, must hold up on issuance replay.
  await duplicate(finalPin);
  await denyUnchanged(()=>confirmation.confirm(context,finalRequest),'CLIENT_BILLING_CONFIRMATION_AUDIT_INVALID');
  await denyUnchanged(()=>issuance.issue(issuerContext,req),'CLIENT_BILLING_ISSUANCE_AUDIT_INVALID');
  await db.userSession.update({where:{id:f.issuerAuth.sessionId},data:{revokedAt:new Date()}});
  await denyUnchanged(()=>issuance.issue(issuerContext,req),'XP_AUTHORITY_DENIED');
  assert.equal((await state()).allocations,0);
  assert.equal((await state()).journals,0);
  console.log('ACC03_R15_CALLSITE_NATIVE_PASS: exact selected confirmation and issuance audit; rollback and replay denial');
 }finally{await db.$disconnect();}
});
