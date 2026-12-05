// New ACC03 native proof; NOT production admission. Fresh owned migrated PG17.11
// only. No actual customer, document bytes, permissions/grants or AR posting.
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {isIP} from 'node:net';
import {createRequire} from 'node:module';

const permissionCodes=['finance.client_billing.confirm','finance.client_invoice.view','documents.document.view','budget.cost.full_view'];
function fixtureTarget(env){
 const identity=env.ACC03_FIXTURE_IDENTITY,address=env.ACC03_FIXTURE_PODMAN_ADDR??'127.0.0.1';
 assert.ok(env.NODE_ENV==='test'&&env.ACC03_NATIVE_TEST==='YES'&&typeof identity==='string'&&/^[a-f0-9]{32}$/.test(identity),'ACC03_DISPOSABLE_FIXTURE_REQUIRED');
 assert.ok(env.DATABASE_URL&&env.DATABASE_URL===env.ACC03_FIXTURE_DATABASE_URL&&!env.DIRECT_URL&&!env.XP_MIGRATION_DATABASE_URL,'ACC03_FIXTURE_URL_REQUIRED');
 const url=new URL(env.DATABASE_URL);
 assert.ok(url.protocol==='postgresql:'&&url.hostname==='127.0.0.1'&&url.port&&url.username&&url.password&&url.pathname==='/erp_billing_r3_'+identity&&!url.hash&&['','?schema=public'].includes(url.search),'ACC03_FIXTURE_URL_INVALID');
 assert.ok(address==='127.0.0.1'||isIP(address)===4&&/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(address),'ACC03_FIXTURE_ADDRESS_INVALID');
 return {identity,address,db:url.pathname.slice(1)};
}
const invalid=(code)=>error=>error?.getResponse?.()?.code===code;
const date=value=>new Date(value+'T00:00:00.000Z');
test('ACC03 held canonical confirmation: exact snapshot, immutable append, replay and stale/scope denial without AR',async()=>{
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
   return {auth,company,project,unassigned,invoice,item,doc,other,foreignDoc};
  });
  const service=new ClientBillingConfirmationService(db,new ProjectAccessService(db,new ProjectScopeService(new AuthorizationService())),new AuditService(db));
  const context={auth:f.auth},selection={projectId:f.project.id,invoiceId:f.invoice.id,sourceDocumentIds:[f.doc.id]};
  const preview=await service.preview(context,selection);
  assert.match(preview.snapshotHash,/^[a-f0-9]{64}$/);assert.equal(preview.arRecognized,false);
  assert.equal(await db.clientBillingConfirmation.count(),0);
  for(const sourceDocumentIds of [[f.other.id],[f.foreignDoc.id]])await assert.rejects(service.preview(context,{...selection,sourceDocumentIds}),invalid('CLIENT_BILLING_CONFIRMATION_STALE'));
  await assert.rejects(service.preview(context,{...selection,projectId:f.unassigned.id}),invalid('PROJECT_ACCESS_DENIED'));
  await assert.rejects(service.preview({auth:{...f.auth,permissions:permissionCodes.filter(x=>x!=='finance.client_billing.confirm')}},selection),invalid('CLIENT_BILLING_CONFIRMATION_DENIED'));
  const request={...selection,expectedSnapshotHash:preview.snapshotHash,requestKey:randomUUID()};
  await assert.rejects(service.confirm(context,{...request,expectedSnapshotHash:'0'.repeat(64)}),invalid('CLIENT_BILLING_CONFIRMATION_STALE'));
  assert.equal(await db.clientBillingConfirmation.count(),0);
  const first=await service.confirm(context,request);
  assert.equal(first.status,'CONFIRMATION_EVIDENCE_ONLY');assert.equal(first.issued,false);assert.equal(first.arRecognized,false);
  assert.deepEqual(await service.confirm(context,request),first);
  await assert.rejects(service.confirm(context,{...request,expectedSnapshotHash:'1'.repeat(64)}),invalid('IDEMPOTENCY_KEY_REUSED'));
  const row=await db.clientBillingConfirmation.findUniqueOrThrow({where:{id:first.id}});
  assert.equal(row.snapshot.totalAmount,'90071992547409.93');assert.equal(row.snapshot.lines[0].amount,'90071992547409.93');
  assert.equal(row.snapshot.documents[0].checksum,f.doc.checksum);
  assert.equal(await db.clientBillingConfirmation.count(),1);
  assert.equal(await db.auditLog.count({where:{companyId:f.company.id,entityId:f.invoice.id,action:'BILLING_CONFIRMATION_EVIDENCE',actorUserId:f.auth.userId}}),1);
  await assert.rejects(db.clientBillingConfirmation.update({where:{id:first.id},data:{snapshotHash:'f'.repeat(64)}}));
  await assert.rejects(db.clientBillingConfirmation.delete({where:{id:first.id}}));
  // A new action against a changed canonical draft cannot use the old pin.
  await db.clientInvoiceItem.update({where:{id:f.item.id},data:{amount:'90071992547409.94'}});
  await assert.rejects(service.confirm(context,{...request,requestKey:randomUUID()}),invalid('CLIENT_BILLING_CONFIRMATION_STALE'));
  assert.deepEqual(await service.confirm(context,request),first);
  const changed=await service.preview(context,selection);assert.notEqual(changed.snapshotHash,preview.snapshotHash);
  await db.document.update({where:{id:f.doc.id},data:{checksum:'d'.repeat(64)}});
  assert.notEqual((await service.preview(context,selection)).snapshotHash,changed.snapshotHash);
  const invoice=await db.clientInvoice.findUniqueOrThrow({where:{id:f.invoice.id}});
  assert.equal(invoice.state,'DRAFT');assert.equal(invoice.approvalInstanceId,null);assert.equal(invoice.approvedAt,null);
  assert.equal(await db.clientReceiptAllocation.count(),0);assert.equal(await db.glJournal.count(),0);
  await db.userSession.update({where:{id:f.auth.sessionId},data:{revokedAt:new Date()}});
  await assert.rejects(service.confirm(context,request),invalid('XP_AUTHORITY_DENIED'));
  assert.equal(await db.clientBillingConfirmation.count(),1);
  console.log('ACC03_CANONICAL_CONFIRMATION_NATIVE_PASS: synthetic evidence only; no issuance, AR or GL');
 }finally{await db.$disconnect();}
});
