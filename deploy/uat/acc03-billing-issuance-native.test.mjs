// New ACC03 issuance delta; NOT production admission. Fresh owned migrated PG17.11 only.
// No actual customer, document bytes, role grants, payment allocation or GL posting.
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {isIP} from 'node:net';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import { verifyReceiptHttp } from './acc03-receipt-http.mjs';

const permissionCodes=['finance.client_billing.confirm','finance.client_invoice.view','documents.document.view','budget.cost.full_view','finance.ar.view'];
function fixtureTarget(env){
 const identity=env.ACC03_FIXTURE_IDENTITY,address=env.ACC03_FIXTURE_PODMAN_ADDR??'127.0.0.1';
 assert.ok(env.NODE_ENV==='test'&&env.ACC03_NATIVE_TEST==='YES'&&typeof identity==='string'&&/^[a-f0-9]{32}$/.test(identity),'ACC03_DISPOSABLE_FIXTURE_REQUIRED');
 assert.ok(env.DATABASE_URL&&env.DATABASE_URL===env.ACC03_FIXTURE_DATABASE_URL&&!env.DIRECT_URL&&!env.XP_MIGRATION_DATABASE_URL,'ACC03_FIXTURE_URL_REQUIRED');
 const url=new URL(env.DATABASE_URL);
 assert.ok(url.protocol==='postgresql:'&&url.hostname==='127.0.0.1'&&url.port&&url.username&&url.password&&url.pathname==='/erp_billing_issue_r5_'+identity&&!url.hash&&['','?schema=public'].includes(url.search),'ACC03_FIXTURE_URL_INVALID');
 assert.ok(address==='127.0.0.1'||isIP(address)===4&&/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(address),'ACC03_FIXTURE_ADDRESS_INVALID');
 return {identity,address,db:url.pathname.slice(1)};
}
const invalid=(code)=>error=>error?.getResponse?.()?.code===code;
const date=value=>new Date(value+'T00:00:00.000Z');
test('ACC03 held issuance: separate issuer, persisted exact evidence, immutable state and receivable classification',async()=>{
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
  // The nested invoice update must resolve legacy THB guard helpers and tables.
  const applyConfig=await db.$queryRaw`SELECT p.prosecdef AS "securityDefiner",
    pg_catalog.array_to_string(p.proconfig, ';') AS config
    FROM pg_catalog.pg_proc p
    WHERE p.oid='public.client_billing_issuance_apply()'::pg_catalog.regprocedure`;
  assert.deepEqual(applyConfig,[{securityDefiner:false,config:'search_path=pg_catalog, public, pg_temp'}]);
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
  const {receivableBasis,eligibleClientReceiptTarget}=require('./dist/finance/client-billing-receivable-contract.js');
  const {verifiedBillingConfirmationIds}=require('./dist/finance/client-billing-selected-confirmation.js');
  const access=new ProjectAccessService(db,new ProjectScopeService(new AuthorizationService()));
  const audit=new AuditService(db);
  const confirmation=new ClientBillingConfirmationService(db,access,audit);
  const issuance=new ClientBillingIssuanceService(db,access,audit);
  const {ClientInvoiceService}=require('./dist/finance/client-invoice.service.js');
  const {ApprovalService}=require('./dist/approval/approval.service.js');
  const {NumberSequenceService}=require('./dist/administration/number-sequence.service.js');
  const ar=new ClientInvoiceService(db,access,new ApprovalService(db),audit,new NumberSequenceService(db));
  const {PaymentService}=require('./dist/finance/payment.service.js');
  const {Prisma}=require('@prisma/client');
  const payments=new PaymentService(db,access,new ApprovalService(db),audit,new NumberSequenceService(db));
  const context={auth:f.auth},issuerContext={auth:f.issuerAuth},selection={projectId:f.project.id,invoiceId:f.invoice.id,sourceDocumentIds:[f.doc.id]};
  const read=()=>db.$transaction(async tx=>{
    const invoice=await tx.clientInvoice.findUniqueOrThrow({where:{id:f.invoice.id},include:{billingIssuances:{include:{confirmation:true}}}});
    const billingIssuanceAudits=await tx.auditLog.findMany({where:{companyId:f.company.id,entityType:'CLIENT_INVOICE',entityId:f.invoice.id,action:'BILLING_ISSUED'},take:2,select:{companyId:true,entityType:true,entityId:true,action:true,actorUserId:true,newValues:true}});
    const verified = invoice.state === 'ISSUED'
      ? await verifiedBillingConfirmationIds(tx, f.company.id, f.project.id, [invoice.id])
      : new Set();
    return {...invoice,billingIssuanceAudits,billingConfirmationVerified:verified.has(invoice.id)};
  },{isolationLevel:'Serializable'});
  const confirm=async()=>{
    const preview=await confirmation.preview(context,selection);
    return confirmation.confirm(context,{...selection,expectedSnapshotHash:preview.snapshotHash,requestKey:randomUUID()});
  };
  const requestFor=pin=>({projectId:f.project.id,invoiceId:f.invoice.id,confirmationId:pin.id,expectedSnapshotHash:pin.snapshotHash,requestKey:randomUUID()});
  const oldPin=await confirm(),oldRequest=requestFor(oldPin);
  assert.equal(receivableBasis(await read()),'INELIGIBLE');
  assert.deepEqual(await ar.accountsReceivable(f.auth,f.project.id),[]);
  assert.deepEqual((await payments.options(f.auth,f.project.id)).clientInvoices,[]);
  await assert.rejects(issuance.issue(context,oldRequest),invalid('CLIENT_BILLING_ISSUANCE_DENIED'));
  await assert.rejects(issuance.issue(issuerContext,{...oldRequest,projectId:f.unassigned.id}),invalid('PROJECT_ACCESS_DENIED'));
  // Direct state change without a transaction-bound issuance must fail.
  await assert.rejects(db.clientInvoice.update({where:{id:f.invoice.id},data:{state:'ISSUED'}}));
  // A changed canonical source invalidates even a well-formed old pin.
  await db.clientInvoiceItem.update({where:{id:f.item.id},data:{amount:'90071992547409.94'}});
  await assert.rejects(issuance.issue(issuerContext,oldRequest));
  assert.equal(await db.clientBillingIssuance.count(),0);
  assert.equal((await read()).state,'DRAFT');
  const freshPin=await confirm(),request=requestFor(freshPin);
  assert.notEqual(freshPin.snapshotHash,oldPin.snapshotHash);
  const first=await issuance.issue(issuerContext,request);
  assert.equal(first.status,'ISSUED');assert.equal(first.glPosted,false);
  assert.deepEqual(await issuance.issue(issuerContext,request),first);
  await assert.rejects(issuance.issue(issuerContext,{...request,expectedSnapshotHash:'0'.repeat(64)}),invalid('IDEMPOTENCY_KEY_REUSED'));
  await assert.rejects(issuance.issue(issuerContext,{...request,requestKey:randomUUID()}),invalid('CLIENT_BILLING_ISSUANCE_STALE'));
  const invoice=await read();
  assert.equal(invoice.state,'ISSUED');assert.equal(invoice.approvalInstanceId,null);assert.equal(invoice.approvedAt,null);
  assert.equal(invoice.billingIssuances.length,1);assert.equal(invoice.billingIssuances[0].confirmation.id,freshPin.id);
  assert.equal(invoice.billingIssuances[0].snapshotHash,freshPin.snapshotHash);
  assert.equal(invoice.totalAmount.toFixed(2),'90071992547409.94');
  assert.equal(receivableBasis(invoice),'CONFIRMED_ISSUED');
  const balances=await ar.accountsReceivable(f.auth,f.project.id);
  assert.equal(balances.length,1);assert.equal(balances[0].id,f.invoice.id);
  assert.equal(balances[0].totalAmount.toFixed(2),'90071992547409.94');
  assert.equal(balances[0].allocatedAmount.toFixed(2),'0.00');
  assert.equal(balances[0].outstandingAmount.toFixed(2),'90071992547409.94');
  assert.deepEqual(Object.keys(balances[0]).sort(),['id','clientInvoiceNumber','invoiceDate','dueDate','currencyCode','totalAmount','customer','allocatedAmount','outstandingAmount'].sort());
  const csv=(await ar.exportAccountsReceivable(context,f.project.id)).toString('utf8');
  assert.ok(csv.includes('90071992547409.94,0.00,90071992547409.94'));
  assert.ok(!csv.includes(freshPin.snapshotHash));
  await assert.rejects(ar.accountsReceivable(f.auth,f.unassigned.id),invalid('PROJECT_ACCESS_DENIED'));
  await assert.rejects(ar.exportAccountsReceivable(issuerContext,f.project.id),invalid('PERMISSION_DENIED'));
  const options=(await payments.options(f.auth,f.project.id)).clientInvoices;
  assert.equal(options.length,1);assert.equal(options[0].id,f.invoice.id);
  assert.equal(options[0].totalAmount.toFixed(2),'90071992547409.94');
  assert.deepEqual(Object.keys(options[0]).sort(),['id','customerId','clientInvoiceNumber','currencyCode','totalAmount'].sort());
  await assert.rejects(payments.options(f.auth,f.unassigned.id),invalid('PROJECT_ACCESS_DENIED'));
  const payment={companyId:f.company.id,projectId:f.project.id,customerId:f.customer.id,currencyCode:'THB',paymentDirection:'INBOUND'};
  assert.equal(eligibleClientReceiptTarget(invoice,payment),true);
  assert.equal(eligibleClientReceiptTarget(invoice,{...payment,projectId:f.unassigned.id}),false);
  assert.equal(eligibleClientReceiptTarget(invoice,{...payment,customerId:randomUUID()}),false);
  assert.equal(await db.clientBillingIssuance.count(),1);
  assert.equal(await db.auditLog.count({where:{companyId:f.company.id,entityId:f.invoice.id,action:'BILLING_ISSUED',actorUserId:f.issuerAuth.userId}}),1);
  await assert.rejects(db.clientBillingIssuance.update({where:{id:first.id},data:{snapshotHash:'f'.repeat(64)}}));
  await assert.rejects(db.clientBillingIssuance.delete({where:{id:first.id}}));
  await assert.rejects(db.clientInvoice.update({where:{id:f.invoice.id},data:{state:'APPROVED'}}));
  await assert.rejects(db.clientInvoiceItem.update({where:{id:f.item.id},data:{amount:'1.00'}}));
  assert.equal(await db.clientReceiptAllocation.count(),0);assert.equal(await db.glJournal.count(),0);
  // Verify the installed function bodies against the current forward migration.
  const migration=readFileSync(new URL('../../apps/api/prisma/migrations/20261205014000_client_receipt_selected_confirmation_integrity/migration.sql',import.meta.url),'utf8');
  const body=migration.split('CREATE OR REPLACE FUNCTION public.erp_client_receipt_allocation_insert_guard()\nRETURNS trigger AS $$\n')[1].split('\n$$ LANGUAGE plpgsql;')[0];
  const installed=await db.$queryRaw`SELECT p.prosrc AS source,p.prosecdef AS "securityDefiner" FROM pg_catalog.pg_proc p WHERE p.oid='public.erp_client_receipt_allocation_insert_guard()'::pg_catalog.regprocedure`;
  assert.equal(installed.length,1);assert.equal(installed[0].source.trim(),body.trim());assert.equal(installed[0].securityDefiner,false);
  const transition=await db.$queryRaw`SELECT t.tgenabled AS enabled,t.tgtype::integer AS type,p.prosecdef AS "securityDefiner" FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid='public.payments'::pg_catalog.regclass AND t.tgname='acc03_client_receipt_transition_guard'`;
  assert.deepEqual(transition,[{enabled:'O',type:19,securityDefiner:false}]);
  // Only synthetic payment rows and permission changes below are rolled back.
  const rollback=Error('ACC03_RECEIPT_GUARD_ROLLBACK');
  await assert.rejects(db.$transaction(async tx=>{
    // The fixture-level authority row is advanced before a synthetic grant.
    const epoch=await tx.$queryRaw`SELECT public.xp_authority_epoch_advance(${f.company.id}::uuid) AS epoch`;
    assert.equal(epoch.length,1);assert.equal(typeof epoch[0].epoch,'bigint');
    const issuerRole=await tx.role.findFirstOrThrow({where:{companyId:f.company.id,roleCode:'FINANCE_OFFICER'}});
    const createPermission=await tx.permission.findUniqueOrThrow({where:{permissionCode:'finance.payment.create'}});
    await tx.rolePermission.create({data:{roleId:issuerRole.id,permissionId:createPermission.id}});
    const managerRole=await tx.role.findFirstOrThrow({where:{companyId:f.company.id,roleCode:'MANAGEMENT'}});
    for(const [roleId,permissionCode] of [[issuerRole.id,'finance.payment.submit'],[managerRole.id,'finance.payment.approve']]){
      const permission=await tx.permission.findUniqueOrThrow({where:{permissionCode}});
      await tx.rolePermission.create({data:{roleId,permissionId:permission.id}});
    }
    const workflow=await tx.approvalWorkflow.create({data:{companyId:f.company.id,workflowCode:'SYN_ACC03_PAY',entityType:'PAYMENT',workflowName:'Synthetic payment',steps:{create:{stepNo:1,stepName:'Synthetic independent checker',requiredApprovals:1,stepRoles:{create:{roleId:managerRole.id}}}}}});
    const paymentDraft=async(n,amount,customerId=f.customer.id)=>tx.payment.create({data:{
      companyId:f.company.id,projectId:f.project.id,customerId,paymentDirection:'INBOUND',
      paymentNumber:'PAY2612-'+String(n).padStart(3,'0'),paymentDate:date('2026-12-03'),
      currencyCode:'THB',amount,createKey:randomUUID(),createPayloadHash:'e'.repeat(64),createdByUserId:f.issuerAuth.userId,
    }});
    const allocate=(p,amount)=>tx.clientReceiptAllocation.create({data:{paymentId:p.id,clientInvoiceId:f.invoice.id,allocatedAmount:amount}});
    const rejected=async(fn,code)=>{
      await tx.$executeRawUnsafe('SAVEPOINT acc03_receipt_negative');
      try{await assert.rejects(fn,e=>String(e?.message).includes(code));}
      finally{await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT acc03_receipt_negative');await tx.$executeRawUnsafe('RELEASE SAVEPOINT acc03_receipt_negative');}
    };
    const valid=await paymentDraft(1,'90071992547409.94');
    await rejected(()=>allocate(valid,'90071992547409.95'),'PAYMENT_ALLOCATION_EXCEEDS_PAYMENT');
    await payments.assertTargetCapacity(tx,valid,'CLIENT_INVOICE',f.invoice.id,new Prisma.Decimal('90071992547409.94'));
    const linked=await allocate(valid,'90071992547409.94');
    await payments.assertAllAllocationsValid(tx,valid);
    assert.equal(linked.allocatedAmount.toFixed(2),'90071992547409.94');
    const excess=await paymentDraft(2,'1.00');
    await assert.rejects(payments.assertTargetCapacity(tx,excess,'CLIENT_INVOICE',f.invoice.id,new Prisma.Decimal('0.01')),invalid('PAYMENT_TARGET_OUTSTANDING_EXCEEDED'));
    await rejected(()=>allocate(excess,'0.01'),'PAYMENT_TARGET_OUTSTANDING_EXCEEDED');
    const otherCustomer=await tx.customer.create({data:{companyId:f.company.id,customerCode:'SYN_OTHER_RECEIPT',customerName:'Synthetic other receipt customer'}});
    const wrong=await paymentDraft(3,'1.00',otherCustomer.id);
    await assert.rejects(payments.assertTargetCapacity(tx,wrong,'CLIENT_INVOICE',f.invoice.id,new Prisma.Decimal('0.01')),invalid('PAYMENT_CLIENT_TARGET_INVALID'));
    await rejected(()=>allocate(wrong,'0.01'),'PAYMENT_CLIENT_TARGET_INVALID');
    assert.equal(await tx.clientReceiptAllocation.count(),1);
    const duplicate=async()=>{
      const prior=await tx.auditLog.findFirstOrThrow({where:{companyId:f.company.id,entityId:f.invoice.id,action:'BILLING_ISSUED'}});
      await tx.auditLog.create({data:{companyId:prior.companyId,entityId:prior.entityId,entityType:prior.entityType,action:prior.action,actorUserId:prior.actorUserId,newValues:prior.newValues}});
    };
    // Run direct SQL negative transitions under savepoints, without relying on
    // service prechecks or allowing an invalid approval to be retained.
    const denyTransition=async(state)=>{
      await tx.$executeRawUnsafe('SAVEPOINT acc03_transition_negative');
      try{
        await duplicate();
        await rejected(()=>tx.payment.update({where:{id:valid.id},data:{state}}),'PAYMENT_CLIENT_TARGET_INVALID');
      }finally{
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT acc03_transition_negative');
        await tx.$executeRawUnsafe('RELEASE SAVEPOINT acc03_transition_negative');
      }
    };
    await denyTransition('SUBMITTED');
    const submitted=await payments.submitWithin(tx,{auth:{...f.issuerAuth,permissions:[...f.issuerAuth.permissions,'finance.payment.submit']}},valid.id,workflow.workflowCode,randomUUID());
    assert.equal(submitted.state,'SUBMITTED');
    await denyTransition('APPROVED');
    const approvals=new ApprovalService(db);
    await approvals.approve(submitted.approvalInstanceId,{...f.auth,permissions:[...f.auth.permissions,'finance.payment.approve']},f.issuerAuth.userId,'Synthetic approved receipt',async approvalTx=>{
      const locked=await approvalTx.payment.findUniqueOrThrow({where:{id:valid.id}});
      await payments.assertAllAllocationsValid(approvalTx,locked);
      const decision=await payments.retainedDecisionEvidence(approvalTx,submitted.approvalInstanceId,f.auth.userId,'APPROVE');
      await approvalTx.payment.update({where:{id:valid.id},data:{state:'APPROVED',approvedByUserId:decision.actionByUserId,approvedAt:decision.actionAt,decidedAt:decision.actionAt}});
    },tx);
    assert.equal((await tx.payment.findUniqueOrThrow({where:{id:valid.id}})).state,'APPROVED');
    const settled=await ar.readAccountsReceivable(tx,f.auth,f.project.id);
    assert.equal(settled.length,1);assert.equal(settled[0].allocatedAmount.toFixed(2),'90071992547409.94');
    assert.equal(settled[0].outstandingAmount.toFixed(2),'0.00');
    assert.equal(await tx.glJournal.count(),0);
    throw rollback;
  },{isolationLevel:'Serializable',timeout:30000}),e=>e===rollback);
  assert.equal(await db.payment.count(),0);
  assert.equal(await db.clientReceiptAllocation.count(),0);
  assert.equal(await db.glJournal.count(),0);
  const retained=await db.$queryRaw`SELECT p.prosrc AS source FROM pg_catalog.pg_proc p WHERE p.oid='public.erp_client_receipt_allocation_insert_guard()'::pg_catalog.regprocedure`;
  assert.equal(retained[0].source.trim(),body.trim());
  console.log('ACC03_RECEIPT_MIGRATION_DELTA_PASS: migrated guards, direct denial and synthetic lifecycle rollback');
  await verifyReceiptHttp({db,f,target,require});
  await db.userSession.update({where:{id:f.issuerAuth.sessionId},data:{revokedAt:new Date()}});
  await assert.rejects(issuance.issue(issuerContext,request),invalid('XP_AUTHORITY_DENIED'));
  assert.equal(await db.clientBillingIssuance.count(),1);
  // A duplicate durable audit is an integrity fault, never a silent omission or a second receivable.
  const priorAudit=await db.auditLog.findFirstOrThrow({where:{companyId:f.company.id,entityId:f.invoice.id,entityType:'CLIENT_INVOICE',action:'BILLING_ISSUED'}});
  await db.auditLog.create({data:{companyId:priorAudit.companyId,entityId:priorAudit.entityId,entityType:priorAudit.entityType,action:priorAudit.action,actorUserId:priorAudit.actorUserId,newValues:priorAudit.newValues}});
  const exportsBefore=await db.auditLog.count({where:{companyId:f.company.id,entityType:'PROJECT',entityId:f.project.id,action:'EXPORT_ACCOUNTS_RECEIVABLE'}});
  await assert.rejects(ar.accountsReceivable(f.auth,f.project.id),invalid('AR_ISSUANCE_INTEGRITY_HOLD'));
  await assert.rejects(payments.options(f.auth,f.project.id),invalid('PAYMENT_CLIENT_TARGET_INVALID'));
  await assert.rejects(ar.exportAccountsReceivable(context,f.project.id),invalid('AR_ISSUANCE_INTEGRITY_HOLD'));
  assert.equal(await db.auditLog.count({where:{companyId:f.company.id,entityType:'PROJECT',entityId:f.project.id,action:'EXPORT_ACCOUNTS_RECEIVABLE'}}),exportsBefore);
  console.log('ACC03_AR_CONSUMER_DELTA_PASS: shared JSON/CSV, exact amounts and evidence hold');
  console.log('ACC03_PAYMENT_CONSUMER_DELTA_PASS: options, locked capacity and full allocation recheck; synthetic rows rolled back');
  console.log('ACC03_CANONICAL_ISSUANCE_NATIVE_PASS: synthetic issuance and readback eligibility; operational release/payment/GL remain held');
 }finally{await db.$disconnect();}
});
