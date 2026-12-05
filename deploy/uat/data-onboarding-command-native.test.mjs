// Native-only fixture: real migrated PostgreSQL + Prisma + actual CLI child.
// No grants, financial posting, retained data, or live acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID,createHash} from 'node:crypto';
import {writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {requireFixtureUrl,isDataIntakeFixture} from './data-intake-fixture-identity.mjs';
import {pinSyntheticOnboardingAuthority} from './data-onboarding-authority-reconcile.mjs';
import {pinOwnedOnboardingMapping} from './data-onboarding-owned-readback.mjs';
import {createSyntheticDocumentWorkspace,pinSyntheticDocumentOnboarding} from './data-onboarding-document-tieout.mjs';
import {pinDocumentReadbackScope} from './data-onboarding-document-readback.mjs';
import {pinIntegratedOnboarding} from './data-onboarding-integrated-readback.mjs';
const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
test('native R12 onboarding compare command uses owned PostgreSQL and actual private bytes',async t=>{
 const url=process.env.DATA_INTAKE_FIXTURE_DATABASE_URL,identity=process.env.DATA_INTAKE_FIXTURE_IDENTITY;
 assert.equal(process.env.NODE_ENV,'test');assert.equal(process.env.DATA_INTAKE_ONBOARDING_TEST,'YES');assert.equal(process.env.DATABASE_URL,url);assert.equal(process.env.DIRECT_URL,undefined);assert.equal(process.env.XP_MIGRATION_DATABASE_URL,undefined);requireFixtureUrl(url,identity);
 const {PrismaClient}=require('@prisma/client'),db=new PrismaClient({datasourceUrl:url,log:[]});let workspace;
 t.after(async()=>{try{await db.$disconnect();}finally{if(workspace)await rm(workspace,{recursive:true,force:true});}});
 assert.equal(await isDataIntakeFixture(db,identity),true);const [version]=await db.$queryRaw`SELECT current_setting('server_version_num') AS version`;assert.equal(version.version,'170011');assert.equal(await db.company.count(),0,'fresh owned database required');
 workspace=await createSyntheticDocumentWorkspace(identity);const a={identity,url,bindings:[],scopes:[],source:[]},d={identity,url,workspace,scopes:[],source:[],mapping:[]};
 for(const tag of ['A','B']){
  const companyKey='SYN_'+tag,sourceCompanyCode=companyKey+'_SOURCE',companyCode=companyKey+'_TARGET',companyId=(await db.company.create({data:{companyCode,companyName:'Synthetic onboarding fixture'}})).id;
  const employee=await db.employee.create({data:{companyId,employeeCode:'E1',employeeName:'Synthetic employee'}}),user=await db.user.create({data:{companyId,employeeId:employee.id,email:randomUUID()+'@example.invalid',displayName:'Synthetic uploader',passwordHash:'fixture-only'}}),customer=await db.customer.create({data:{companyId,customerCode:'C1',customerName:'Synthetic customer'}}),project=await db.project.create({data:{companyId,customerId:customer.id,projectCode:'P1',projectName:'Synthetic project',contractValue:'0.00',plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2026-12-31')}});
  await db.projectMember.create({data:{projectId:project.id,employeeId:employee.id,projectRole:'Member',startDate:new Date('2026-01-01')}});
  a.bindings.push({companyKey,sourceCompanyCode,targetCompanyCode:companyCode});a.scopes.push({companyId,companyCode,observations:[{userId:user.id,userKey:'SYN_UPLOADER',effectiveRoleCodes:[],effectivePermissions:[]}]});
  const row=v=>({companyCode:sourceCompanyCode,...v});a.source.push({companyCode:sourceCompanyCode,employees:[row({employeeCode:'E1',isActive:true})],projects:[row({projectCode:'P1',isActive:true})],roles:[],users:[row({userKey:'SYN_UPLOADER',employeeCode:'E1',isActive:true,roleCodes:[],effectiveRoleCodes:[],effectivePermissions:[]})],members:[row({projectCode:'P1',employeeCode:'E1',projectRole:'Member',startDate:'2026-01-01',endDate:null,isActive:true})],workflows:[]});d.scopes.push({companyKey,companyCode,companyId});
  if(tag==='A'){
   const type=await db.documentType.create({data:{companyId,documentTypeCode:'DOC',documentTypeName:'Synthetic type'}}),storageKey=randomUUID(),bytes=Buffer.from('synthetic native onboarding bytes'),checksum=createHash('sha256').update(bytes).digest('hex');await writeFile(join(workspace,storageKey),bytes,{mode:0o600,flag:'wx'});
   const doc=await db.document.create({data:{companyId,documentTypeId:type.id,uploadedByUserId:user.id,storageProvider:'LOCAL',storageKey,fileName:'sample.txt',mimeType:'text/plain',fileSizeBytes:bytes.length,checksum}});
   d.source.push({companyKey,documentKey:'SYN_DOC',documentTypeCode:'DOC',uploaderKey:'SYN_UPLOADER',fileName:'sample.txt',mimeType:'text/plain',bytes:bytes.length,checksum,isActive:true});d.mapping.push({companyKey,documentKey:'SYN_DOC',companyId,documentId:doc.id,storageKey,uploaderId:user.id,uploaderKey:'SYN_UPLOADER'});
  }
 }
 const ap=pinSyntheticOnboardingAuthority({bindings:a.bindings,snapshots:a.source,side:'source'});assert.equal(ap.status,'SYNTHETIC_ONBOARDING_AUTHORITY_PINNED');a.expectedSourceFingerprint=ap.fingerprint;a.expectedMappingFingerprint=ap.mappingFingerprint;a.expectedPhysicalMappingFingerprint=pinOwnedOnboardingMapping(a);
 const dp=pinSyntheticDocumentOnboarding(d);assert.equal(dp.status,'SYNTHETIC_DOCUMENT_TIEOUT_PINNED');d.expectedSourceFingerprint=dp.sourceFingerprint;d.expectedMappingFingerprint=dp.mappingFingerprint;d.expectedScopeFingerprint=pinDocumentReadbackScope(d);
 const expectedIntegratedFingerprint=pinIntegratedOnboarding({authority:a,documents:d});assert.match(expectedIntegratedFingerprint,/^[a-f0-9]{64}$/u);
 const {identity:ai,url:au,...authority}=a,{identity:di,url:du,workspace:dw,...documents}=d,input={authority,documents,expectedIntegratedFingerprint};
 const cli=fileURLToPath(new URL('./data-onboarding-fixture-command.mjs',import.meta.url)),run=x=>spawnSync(process.execPath,[cli,'--compare'],{input:JSON.stringify(x),encoding:'utf8',timeout:150000,env:{...process.env,DATA_INTAKE_DOCUMENT_WORKSPACE:workspace}});
 const snapshot=async()=>({documents:await db.document.findMany({orderBy:{id:'asc'}}),users:await db.user.findMany({orderBy:{id:'asc'},select:{id:true,companyId:true,employeeId:true,isActive:true}}),members:await db.projectMember.findMany({orderBy:{id:'asc'}}),grants:await db.userRole.count(),audit:await db.auditLog.count()});
 const before=await snapshot(),first=run(input);assert.equal(first.status,0);assert.doesNotMatch(first.stdout+first.stderr,/postgresql:|sample.txt|SYN_UPLOADER/);const result=JSON.parse(first.stdout);assert.equal(result.status,'SYNTHETIC_INTEGRATED_ONBOARDING_RECONCILED');assert.equal(result.checkedDatasetPairs,12);assert.equal(result.documentCount,1);assert.equal(result.liveSessionVerified,false);assert.equal(result.actualGrants,false);assert.deepEqual(await snapshot(),before);
 const invalid=run({...input,expectedIntegratedFingerprint:'0'.repeat(64)});assert.equal(invalid.status,1);assert.equal(JSON.parse(invalid.stdout).status,'HOLD');assert.deepEqual(await snapshot(),before);
 await writeFile(join(workspace,d.mapping[0].storageKey),Buffer.alloc(d.source[0].bytes,120));const corrupted=run(input);assert.equal(corrupted.status,1);assert.equal(JSON.parse(corrupted.stdout).documentCount,undefined);assert.deepEqual(await snapshot(),before);
});
