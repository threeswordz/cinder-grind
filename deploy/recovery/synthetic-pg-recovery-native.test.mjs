// Only invoked by the data-specific owned-cluster --encrypted-recovery mode.
// Actual PG17.11 custom dump, encrypted pair, isolated restore, and exact tie-out.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,realpath,readdir,rm,lstat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {validateSyntheticPgPair,readSyntheticPgProof,assertDistinctSyntheticPgPair,readSyntheticPgInventory,readSyntheticPgSequences} from './synthetic-pg-readback.mjs';
import {reconcileSyntheticPgInventory} from './synthetic-pg-inventory.mjs';
import {pinSyntheticPgSchema,compareSyntheticPgStructure} from './synthetic-pg-structure.mjs';
import {encryptPairedRecoverySet,stageDecryptedPairedRecoverySet} from './encrypted-paired-recovery-set.mjs';
import {verifySyntheticRestoreTarInventory} from './synthetic-restore-tar-inventory.mjs';
import {assertKeylessArchiveListing} from './xp-check-keyless-archive.mjs';
import {readOwnedMasterSnapshot} from '../uat/data-intake-disposable-target.mjs';
import {prepareSyntheticMasterTransaction} from '../uat/data-master-transaction.mjs';
import {ownedCanonicalPlanFingerprint} from '../uat/data-owned-canonical-pin.mjs';
import {executeAuditedOwnedCanonicalMasterServiceTransaction as executeAudited} from '../uat/data-master-pg-transaction.mjs';
const here=fileURLToPath(new URL('.',import.meta.url));
const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
const entry=(name,b)=>({name,bytes:b.length,sha256:sha(b)});
function run(command,args,env,options={}){const result=spawnSync(command,args,{env,encoding:'utf8',timeout:180000,maxBuffer:8*1024*1024,...options});assert.equal(result.status,0,'synthetic recovery subprocess failed: '+command.split('/').at(-1));return result.stdout;}
test('authenticated PostgreSQL 17.11 recovery preserves migrated synthetic database and Documents',async()=>{
 const identity=process.env.DATA_INTAKE_FIXTURE_IDENTITY,sourceUrl=process.env.DATA_INTAKE_FIXTURE_DATABASE_URL,restoreUrl=process.env.DATA_INTAKE_RESTORE_DATABASE_URL,pgbin=process.env.DATA_INTAKE_RECOVERY_PG_BIN;
 assert.equal(process.env.NODE_ENV,'test');assert.equal(process.env.DATA_INTAKE_ENCRYPTED_RECOVERY_TEST,'YES');assert.equal(process.env.DATABASE_URL,sourceUrl);assert.equal(process.env.XP_MIGRATION_DATABASE_URL,undefined);assert.equal(process.env.DIRECT_URL,undefined);assert.equal(process.env.DATA_INTAKE_PODMAN_SERVER_ADDR,undefined);
 const pair=validateSyntheticPgPair(sourceUrl,restoreUrl,identity),referenceDatabase='data_reference_'+identity;assert.ok(pgbin&&resolve(pgbin)===pgbin);
 const {PrismaClient}=require('@prisma/client');const source=new PrismaClient({datasourceUrl:sourceUrl}),restored=new PrismaClient({datasourceUrl:restoreUrl});
 let workspace,key;
 try{
  const prove=async()=>{const a=await readSyntheticPgProof(source,identity,'intake'),b=await readSyntheticPgProof(restored,identity,'restore');assertDistinctSyntheticPgPair(a,b);};await prove();assert.equal(await source.company.count(),0,'fresh migrated synthetic source required');
  workspace=await mkdtemp(join(await realpath(tmpdir()),'erp-synthetic-pg-restore-'));key=randomBytes(32);
  const plain=join(workspace,'plain'),documents=join(workspace,'documents'),encrypted=join(workspace,'encrypted'),staged=join(workspace,'staged'),output=join(workspace,'output');for(const dir of [plain,documents,output])await mkdir(dir,{mode:0o700});
  const passFile=join(workspace,'pgpass'),password=new URL(sourceUrl).password;await writeFile(passFile,[pair.sourceDatabase,pair.restoreDatabase,referenceDatabase].map(n=>`127.0.0.1:${pair.port}:${n}:postgres:${password}\n`).join(''),{mode:0o600,flag:'wx'});
  const env={PATH:pgbin+':'+process.env.PATH,LC_ALL:'C',TAR_OPTIONS:'',PGHOST:'127.0.0.1',PGPORT:pair.port,PGUSER:'postgres',PGPASSFILE:passFile};
  for(const cmd of ['createdb','pg_dump','pg_restore','psql'])assert.match(run(join(pgbin,cmd),['--version'],env),/\(PostgreSQL\) 17\.11(?:\s|$)/u);
  const nativeUrl=kind=>`postgresql://postgres@127.0.0.1:${pair.port}/${kind}`;
  const empty=()=>run(process.execPath,[join(here,'verify-empty-database.mjs'),nativeUrl(pair.restoreDatabase)],env);empty();
  // Fixture setup, NOT imports: two synthetic Companies and independently
  // identifiable rows, exact decimals, one LOCAL document and its audit event.
  const company=await source.company.create({data:{companyCode:'SYN_RESTORE_MAIN',companyName:'Synthetic restore main'}}),foreign=await source.company.create({data:{companyCode:'SYN_RESTORE_OTHER',companyName:'Synthetic restore other'}});
  const user=await source.user.create({data:{companyId:company.id,email:'restore-fixture@example.invalid',displayName:'Synthetic restore actor',passwordHash:'fixture-only'}});
  const {MasterDataService}=require('../../apps/api/dist/master-data/master-data.service.js');
  const {AuditService}=require('../../apps/api/dist/audit/audit.service.js');
  const {persistXpTestSession}=require('../../apps/api/dist/authorization/xp-test-session.fixture.js');
  const auth=await persistXpTestSession(source,{sessionId:randomUUID(),userId:user.id,companyId:company.id,email:user.email,displayName:user.displayName,roleCodes:[],permissions:['master.customer.manage'],csrfTokenHash:'0'.repeat(64)});
  const context={auth,correlationId:randomUUID()},master=new MasterDataService(source,new AuditService(source));
  const companyCode=company.companyCode;
  const headers={company:'companyCode,companyName,baseCurrencyCode,isActive',uom:'companyCode,uomCode,uomName,decimalPlaces,isActive',supplier:'companyCode,supplierCode,supplierName,shortName,isActive',employee:'companyCode,employeeCode,employeeName,jobTitle,isActive',material:'companyCode,materialCode,materialName,description,defaultUomCode,materialCategory,isActive',documentType:'companyCode,documentTypeCode,documentTypeName,isActive',customer:'companyCode,customerCode,customerName,isActive',status:'companyCode,entityType,statusCode,isActive',project:'companyCode,projectCode,projectName,customerCode,statusCode,contractValue,contractCurrencyCode,plannedStartDate,plannedCompletionDate,location,description,isActive',warehouse:'companyCode,warehouseCode,warehouseName,projectCode,isSiteWarehouse,location,isActive',wbs:'companyCode,projectCode,wbsCode,wbsName,parentWbsCode,isActive',costCode:'companyCode,costCode,costName,isActive',boq:'companyCode,projectCode,boqName,currencyCode',boqSection:'companyCode,projectCode,sectionCode,sectionName,sortOrder,isActive',boqItem:'companyCode,projectCode,sectionCode,itemCode,description,quantity,uomCode,rate,wbsCode,costCode,sortOrder,isActive'};
  const csv=Object.fromEntries(Object.entries(headers).map(([k,h])=>[k,h+'\n']));csv.customer+=companyCode+',C1,Synthetic customer,true\n';
  const {target}=await source.$transaction(tx=>readOwnedMasterSnapshot(tx,identity,companyCode,company.id),{isolationLevel:'RepeatableRead'});assert.ok(target);
  const plan=prepareSyntheticMasterTransaction({companyCode,source:csv,target});assert.equal(plan.status,'SYNTHETIC_BATCH_PREPARED');
  const request={url:sourceUrl,identity,companyCode,expectedCompanyId:company.id,source:csv,receipt:plan,expectedPlanFingerprint:plan.planFingerprint};request.expectedOwnedPlanFingerprint=ownedCanonicalPlanFingerprint(request);assert.ok(request.expectedOwnedPlanFingerprint);
  const audited=await executeAudited(request,{master,context});assert.equal(audited.status,'SYNTHETIC_TRANSACTION_RECONCILED');assert.equal(audited.auditCount,1);assert.match(audited.auditFingerprint,/^[a-f0-9]{64}$/u);
  const replay=await executeAudited({...request,expectedAuditFingerprint:audited.auditFingerprint},{master,context});assert.equal(replay.status,'SYNTHETIC_TRANSACTION_REPLAY_NOOP');assert.equal(replay.auditFingerprint,audited.auditFingerprint);
  assert.equal((await executeAudited(request,{master,context})).status,'HOLD');assert.equal((await executeAudited({...request,expectedAuditFingerprint:'0'.repeat(64)},{master,context})).status,'HOLD');
  const auditRow=await source.auditLog.findFirstOrThrow({where:{companyId:company.id,correlationId:context.correlationId}});assert.equal(await source.auditLog.count({where:{companyId:company.id,correlationId:context.correlationId}}),1);
  const customer=await source.customer.findFirstOrThrow({where:{companyId:company.id,customerCode:'C1'}});assert.equal(auditRow.entityId,customer.id);
  await source.customer.create({data:{companyId:foreign.id,customerCode:'C1',customerName:'Unrelated synthetic customer'}});
  const status=await source.statusDefinition.create({data:{companyId:company.id,entityType:'PROJECT',statusCode:'OPEN',statusLabel:'Open'}});
  const project=await source.project.create({data:{companyId:company.id,customerId:customer.id,statusDefinitionId:status.id,projectCode:'P1',projectName:'Synthetic project',contractValue:'90071992547409.93',contractCurrencyCode:'THB',plannedStartDate:new Date('2026-01-01Z'),plannedCompletionDate:new Date('2026-12-31Z')}});
  const docType=await source.documentType.create({data:{companyId:company.id,documentTypeCode:'SYN_DOC',documentTypeName:'Synthetic document'}});
  const storageKey=randomUUID(),body=Buffer.from('synthetic document bytes'),sentinel='.construction-erp-storage-ready',deployment='SYN_'+identity,sentinelBytes=Buffer.from('construction-erp-production-storage-v1:'+deployment+'\n');
  const doc=await source.document.create({data:{companyId:company.id,documentTypeId:docType.id,fileName:'fixture.txt',storageProvider:'LOCAL',storageKey,mimeType:'text/plain',fileSizeBytes:body.length,uploadedByUserId:user.id,checksum:sha(body)}});
  await source.auditLog.create({data:{companyId:company.id,entityType:'DOCUMENT',entityId:doc.id,action:'CREATE',actorUserId:user.id,newValues:{id:doc.id,storageKey,checksum:sha(body)},correlationId:randomUUID()}});
  await writeFile(join(documents,storageKey),body,{mode:0o600});await writeFile(join(documents,sentinel),sentinelBytes,{mode:0o600});const expectedDocuments=[entry(storageKey,body),entry(sentinel,sentinelBytes)];
  const structure=async(db,kind,name)=>({schema:pinSyntheticPgSchema(run(join(pgbin,'pg_dump'),['--schema-only','--no-owner','--no-privileges','--dbname='+name],env,{maxBuffer:32*1024*1024})),sequences:await readSyntheticPgSequences(db,identity,kind)});
  const originalStructure=await structure(source,'intake',pair.sourceDatabase);assert.equal(originalStructure.schema.status,'SYNTHETIC_PG_SCHEMA_PINNED');const expectedStructure={schemaFingerprint:originalStructure.schema.fingerprint,sequenceFingerprint:originalStructure.sequences.fingerprint};
  // PostgreSQL rewrites some expressions (varchar IN lists, BETWEEN) the first time they are reloaded, so a restored
  // schema is never byte-equal to its source. Compare it with the source's schema put through that same one reload.
  const schemaDump=join(workspace,'schema.dump');
  run(join(pgbin,'createdb'),['--no-password','--maintenance-db='+pair.sourceDatabase,referenceDatabase],env);
  run(join(pgbin,'pg_dump'),['--format=custom','--schema-only','--no-owner','--no-privileges','--file='+schemaDump,'--dbname='+pair.sourceDatabase],env);
  run(join(pgbin,'pg_restore'),['--single-transaction','--exit-on-error','--no-owner','--no-privileges','--dbname='+referenceDatabase,schemaDump],env);
  const referenceStructure={schema:pinSyntheticPgSchema(run(join(pgbin,'pg_dump'),['--schema-only','--no-owner','--no-privileges','--dbname='+referenceDatabase],env,{maxBuffer:32*1024*1024})),sequences:originalStructure.sequences};
  assert.equal(referenceStructure.schema.status,'SYNTHETIC_PG_SCHEMA_PINNED');const restoredExpected={schemaFingerprint:referenceStructure.schema.fingerprint,sequenceFingerprint:originalStructure.sequences.fingerprint};
  const before=await readSyntheticPgInventory(source,identity,'intake');assert.ok(before.entries.some(e=>e.name==='public.documents'&&e.rowCount===1));assert.ok(before.entries.some(e=>e.name==='public.companies'&&e.rowCount===2));
  const dump=join(plain,'database.dump'),archive=join(plain,'documents.tar.gz');await prove();
  run(join(pgbin,'pg_dump'),['--format=custom','--no-owner','--no-privileges','--exclude-table-data=xp_check_private.signing_keys','--file='+dump,'--dbname='+pair.sourceDatabase],env);await assertKeylessArchiveListing(run(join(pgbin,'pg_restore'),['--list',dump],env).split('\n'));
  run('tar',['--format=ustar','--create','--gzip','--file='+archive,'--directory='+documents,storageKey,sentinel],env);
  const {chmod}=await import('node:fs/promises');await chmod(dump,0o600);await chmod(archive,0o600);
  const release=randomBytes(20).toString('hex'),setId='SYN-PG-'+identity,createdAt=new Date().toISOString().replace(/\.\d{3}Z$/u,'Z');
  run(process.execPath,[join(here,'manifest.mjs'),'create',plain],{...env,DATABASE_URL:sourceUrl,RECOVERY_SET_ID:setId,RECOVERY_CREATED_AT:createdAt,RELEASE_COMMIT:release,STORAGE_DEPLOYMENT_ID:deployment,POSTGRES_SERVER_VERSION:'17.11',PG_DUMP_VERSION:'17.11',RECOVERY_DOCUMENT_FILE_COUNT:String(expectedDocuments.length)});
  await writeFile(join(plain,'RECOVERY-SET.READY'),setId+'\n',{mode:0o600});const manifestSha256=sha(await readFile(join(plain,'manifest.json')));
  const receipt=await encryptPairedRecoverySet({source:plain,target:encrypted,key,manifestSha256,expectedRelease:release});assert.equal(receipt.encryptedSetVerified,true);
  const stagedReceipt=await stageDecryptedPairedRecoverySet({root:encrypted,target:staged,key,manifestSha256,expectedRelease:release,receiptSha256:receipt.receiptSha256});assert.equal(stagedReceipt.status,'DECRYPTED_PAIRED_SET_STAGED');
  const stagedArchive=join(staged,'documents.tar.gz'),stagedDump=join(staged,'database.dump');assert.equal(verifySyntheticRestoreTarInventory(await readFile(stagedArchive),expectedDocuments).status,'SYNTHETIC_TAR_INVENTORY_VERIFIED');
  run('bash',[join(here,'verify-recovery-set.sh'),staged],{...env,EXPECTED_RECOVERY_RELEASE_COMMIT:release,EXPECTED_STORAGE_DEPLOYMENT_ID:deployment});await assertKeylessArchiveListing(run(join(pgbin,'pg_restore'),['--list',stagedDump],env).split('\n'));
  await prove();empty();run(join(pgbin,'pg_restore'),['--single-transaction','--exit-on-error','--no-owner','--no-privileges','--dbname='+pair.restoreDatabase,stagedDump],env);
  const after=await readSyntheticPgInventory(restored,identity,'restore');assert.equal(reconcileSyntheticPgInventory(before,after,before.fingerprint).status,'SYNTHETIC_PG_INVENTORY_RECONCILED');assert.equal(reconcileSyntheticPgInventory(before,await readSyntheticPgInventory(source,identity,'intake'),before.fingerprint).status,'SYNTHETIC_PG_INVENTORY_RECONCILED');
  assert.equal(compareSyntheticPgStructure(referenceStructure,await structure(restored,'restore',pair.restoreDatabase),restoredExpected).status,'SYNTHETIC_PG_STRUCTURE_RECONCILED');
  assert.equal(compareSyntheticPgStructure(originalStructure,await structure(source,'intake',pair.sourceDatabase),expectedStructure).status,'SYNTHETIC_PG_STRUCTURE_RECONCILED');
  run('tar',['--extract','--gzip','--no-same-owner','--no-same-permissions','--directory='+output,'--file='+stagedArchive],env);assert.deepEqual((await readdir(output)).sort(),expectedDocuments.map(d=>d.name).sort());
  for(const d of expectedDocuments){const path=join(output,d.name),stat=await lstat(path);assert.ok(stat.isFile()&&stat.nlink===1);assert.equal(stat.size,d.bytes);assert.equal(sha(await readFile(path)),d.sha256);}
  const metadata=await restored.document.findUniqueOrThrow({where:{id:doc.id}});assert.equal(metadata.companyId,company.id);assert.equal(metadata.storageProvider,'LOCAL');assert.equal(metadata.storageKey,storageKey);assert.equal(metadata.fileSizeBytes,body.length);assert.equal(metadata.checksum,sha(await readFile(join(output,metadata.storageKey))));
  assert.deepEqual(await restored.auditLog.findUniqueOrThrow({where:{id:auditRow.id}}),auditRow);
  assert.equal((await restored.project.findUniqueOrThrow({where:{id:project.id}})).contractValue.toFixed(2),'90071992547409.93');assert.equal(await restored.customer.count({where:{companyId:foreign.id}}),1);
  // Deliberate same-count one-satang target corruption must fail reconciliation.
  await restored.project.update({where:{id:project.id},data:{contractValue:'90071992547409.94'}});assert.equal(reconcileSyntheticPgInventory(before,await readSyntheticPgInventory(restored,identity,'restore'),before.fingerprint).status,'HOLD');
  assert.equal(reconcileSyntheticPgInventory(before,await readSyntheticPgInventory(source,identity,'intake'),before.fingerprint).status,'SYNTHETIC_PG_INVENTORY_RECONCILED');
  // A real schema difference must still be refused.
  await restored.$executeRawUnsafe('ALTER TABLE public.customers ADD CONSTRAINT synthetic_schema_drift CHECK (true)');
  assert.equal(compareSyntheticPgStructure(referenceStructure,await structure(restored,'restore',pair.restoreDatabase),restoredExpected).status,'HOLD');
  console.log(JSON.stringify({status:'SYNTHETIC_PG_AUTHENTICATED_RESTORE_RECONCILED',tables:after.tableCount,rows:after.totalRows,documentObjects:2,fingerprint:before.fingerprint,runtimeAdmission:false,productionAuthorized:false}));
 }finally{key?.fill(0);try{await Promise.all([source.$disconnect(),restored.$disconnect()]);}finally{if(workspace)await rm(workspace,{recursive:true,force:true});}}
});
