// Fresh owned native fixture only; no retained data or operational posting.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID,createHash} from 'node:crypto';
import {writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {reconstructSyntheticResidual,assessSyntheticResidualState} from './data-master-residual-state.mjs';
import {masterTargetFingerprint} from './data-master-reconciliation-pin.mjs';
import {requireFixtureUrl,isDataIntakeFixture,readOwnedMasterSnapshot} from './data-intake-disposable-target.mjs';
import {prepareStagedMasterImport} from './data-master-staged-plan.mjs';
import {executeJournaledStagedMasterImport} from './data-master-staged-service.mjs';
import {createSyntheticReceiptWorkspace} from './data-owned-receipt-journal.mjs';
import {pinOwnedResidualReadback} from './data-master-residual-owned-readback.mjs';
import {pinSyntheticOnboardingAuthority} from './data-onboarding-authority-reconcile.mjs';
import {pinOwnedOnboardingMapping} from './data-onboarding-owned-readback.mjs';
import {createSyntheticDocumentWorkspace,pinSyntheticDocumentOnboarding} from './data-onboarding-document-tieout.mjs';
import {pinDocumentReadbackScope} from './data-onboarding-document-readback.mjs';
import {pinIntegratedOnboarding} from './data-onboarding-integrated-readback.mjs';
import {preflightOpeningBalanceSource} from './data-opening-balance-source.mjs';
import {bindOpeningTargetPin} from './data-opening-balance-target-pin.mjs';
import {pinOwnedOpeningBalanceMapping,pinMappedOpeningBalancePair} from './data-opening-balance-reconcile.mjs';
import {pinCompleteOnboardingReadback,reconcileCompleteOnboardingReadback} from './data-onboarding-complete-readback-r14.mjs';
const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
const headers={company:'companyCode,companyName,baseCurrencyCode,isActive',uom:'companyCode,uomCode,uomName,decimalPlaces,isActive',supplier:'companyCode,supplierCode,supplierName,shortName,isActive',employee:'companyCode,employeeCode,employeeName,jobTitle,isActive',material:'companyCode,materialCode,materialName,description,defaultUomCode,materialCategory,isActive',documentType:'companyCode,documentTypeCode,documentTypeName,isActive',customer:'companyCode,customerCode,customerName,isActive',status:'companyCode,entityType,statusCode,isActive',project:'companyCode,projectCode,projectName,customerCode,statusCode,contractValue,contractCurrencyCode,plannedStartDate,plannedCompletionDate,location,description,isActive',warehouse:'companyCode,warehouseCode,warehouseName,projectCode,isSiteWarehouse,location,isActive',wbs:'companyCode,projectCode,wbsCode,wbsName,parentWbsCode,isActive',costCode:'companyCode,costCode,costName,isActive',boq:'companyCode,projectCode,boqName,currencyCode',boqSection:'companyCode,projectCode,sectionCode,sectionName,sortOrder,isActive',boqItem:'companyCode,projectCode,sectionCode,itemCode,description,quantity,uomCode,rate,wbsCode,costCode,sortOrder,isActive'};
const sha=b=>createHash('sha256').update(b).digest('hex');
test('R14 actual canonical readers compose sealed staged audit, authority, Documents and mapped balances',async t=>{
 const url=process.env.DATA_INTAKE_FIXTURE_DATABASE_URL,identity=process.env.DATA_INTAKE_FIXTURE_IDENTITY,cutover=process.env.DATA_INTAKE_CUTOVER_SOURCE_TEST==='YES';
 assert.ok(process.env.DATA_INTAKE_CUTOVER_SOURCE_TEST===undefined||cutover);
 assert.equal(process.env.NODE_ENV,'test');assert.equal(process.env.DATA_INTAKE_COMPLETE_ONBOARDING_TEST,'YES');assert.equal(process.env.DATA_INTAKE_CANONICAL_IMPORT_TEST,'YES');assert.equal(process.env.DATABASE_URL,url);assert.equal(process.env.DIRECT_URL,undefined);assert.equal(process.env.XP_MIGRATION_DATABASE_URL,undefined);requireFixtureUrl(url,identity);
 const {PrismaService}=require('../../apps/api/dist/prisma/prisma.service.js'),{MasterDataService}=require('../../apps/api/dist/master-data/master-data.service.js'),{AuditService}=require('../../apps/api/dist/audit/audit.service.js'),{persistXpTestSession}=require('../../apps/api/dist/authorization/xp-test-session.fixture.js');
 const db=new PrismaService({datasourceUrl:url}),workspaces=[];t.after(async()=>{try{await db.$disconnect();}finally{await Promise.all(workspaces.map(p=>rm(p,{recursive:true,force:true})));}});
 assert.equal(await isDataIntakeFixture(db,identity),true);const [version]=await db.$queryRaw`SELECT current_setting('server_version_num') AS version`;assert.equal(version.version,'170011');assert.equal(await db.company.count(),0,'fresh owned migrated fixture required');
 const master=new MasterDataService(db,new AuditService(db)),workspace=await createSyntheticDocumentWorkspace(identity);workspaces.push(workspace);
 const authority={identity,url,bindings:[],scopes:[],source:[]},documents={identity,url,workspace,scopes:[],source:[],mapping:[]},residual={identity,url,scopes:[]},opening={scopes:[]},original=[],receipts=[],files=[],expectedTargets=[],partialTargets=[],physicalTargets=[],partialPhysicalTargets=[];
 for(const tag of ['A','B']){
  const companyKey='SYN_'+tag,companyCode=companyKey+'_TARGET',sourceCompanyCode=companyKey+'_SOURCE',companyId=(await db.company.create({data:{companyCode,companyName:'Synthetic company'}})).id;
  const employee=await db.employee.create({data:{companyId,employeeCode:'EMP',employeeName:'Synthetic employee'}}),user=await db.user.create({data:{companyId,employeeId:employee.id,email:randomUUID()+'@example.invalid',displayName:'Synthetic actor',passwordHash:'fixture-only'}}),permissions=['master.supplier.manage'];
  const auth=await persistXpTestSession(db,{sessionId:randomUUID(),userId:user.id,companyId,email:user.email,displayName:user.displayName,roleCodes:[],permissions,csrfTokenHash:'0'.repeat(64)});
  const customer=await db.customer.create({data:{companyId,customerCode:'C1',customerName:'Synthetic customer'}}),status=await db.statusDefinition.create({data:{companyId,entityType:'PROJECT',statusCode:'OPEN',statusLabel:'Open'}}),project=await db.project.create({data:{companyId,customerId:customer.id,statusDefinitionId:status.id,projectCode:'P1',projectName:'Synthetic project',contractValue:'0.00',contractCurrencyCode:'THB',plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2026-12-31')}});
  await db.warehouse.create({data:{companyId,projectId:project.id,warehouseCode:'SITE',warehouseName:'Synthetic site',isSiteWarehouse:true}});await db.projectMember.create({data:{projectId:project.id,employeeId:employee.id,projectRole:'Member',startDate:new Date('2026-01-01')}});
  const type=await db.documentType.create({data:{companyId,documentTypeCode:'DOC',documentTypeName:'Synthetic type'}}),storageKey=randomUUID(),body=Buffer.from('synthetic R14 document '+tag),checksum=sha(body),file=join(workspace,storageKey);await writeFile(file,body,{mode:0o600,flag:'wx'});files.push({file,body});
  const doc=await db.document.create({data:{companyId,documentTypeId:type.id,uploadedByUserId:user.id,storageProvider:'LOCAL',storageKey,fileName:'fixture.txt',mimeType:'text/plain',fileSizeBytes:body.length,checksum}});
  documents.scopes.push({companyKey,companyCode,companyId});documents.source.push({companyKey,documentKey:'SYN_DOC',documentTypeCode:'DOC',uploaderKey:'SYN_ACTOR',fileName:'fixture.txt',mimeType:'text/plain',bytes:body.length,checksum,isActive:true});documents.mapping.push({companyKey,documentKey:'SYN_DOC',companyId,documentId:doc.id,storageKey,uploaderId:user.id,uploaderKey:'SYN_ACTOR'});
  authority.bindings.push({companyKey,sourceCompanyCode,targetCompanyCode:companyCode});authority.scopes.push({companyId,companyCode,observations:[{userId:user.id,userKey:'SYN_ACTOR',effectiveRoleCodes:auth.roleCodes,effectivePermissions:permissions}]});const row=v=>({companyCode:sourceCompanyCode,...v});authority.source.push({companyCode:sourceCompanyCode,employees:[row({employeeCode:'EMP',isActive:true})],projects:[row({projectCode:'P1',isActive:true})],roles:auth.roleCodes.map(roleCode=>row({roleCode,isActive:true,permissions})),users:[row({userKey:'SYN_ACTOR',employeeCode:'EMP',isActive:true,roleCodes:auth.roleCodes,effectiveRoleCodes:auth.roleCodes,effectivePermissions:permissions})],members:[row({projectCode:'P1',employeeCode:'EMP',projectRole:'Member',startDate:'2026-01-01',endDate:null,isActive:true})],workflows:[]});
  const before=await db.$transaction(async tx=>{await tx.$executeRaw`SET TRANSACTION READ ONLY`;const r=await readOwnedMasterSnapshot(tx,identity,companyCode,companyId);assert.ok(r.target);return r.target;},{isolationLevel:'RepeatableRead'});
  const source=Object.fromEntries(Object.entries(headers).map(([k,h])=>[k,h+'\n']));source.supplier+=companyCode+',SUP,Synthetic supplier,,true\n';source.employee+=companyCode+',E2,Deferred employee,,true\n';if(cutover)source.costCode+=companyCode+',CC1,Deferred cost code,true\n';
  const args={identity,url,companyCode,expectedCompanyId:companyId,source,target:before},plan=prepareStagedMasterImport(args);assert.equal(plan.status,'SYNTHETIC_STAGED_PLAN_PREPARED');assert.equal(plan.admittedInsertCount,1);assert.equal(plan.deferredInsertCount,cutover?2:1);
  const correlationId=randomUUID(),receiptWorkspace=await createSyntheticReceiptWorkspace(identity);workspaces.push(receiptWorkspace);const first=await executeJournaledStagedMasterImport({...args,plan,expectedStageFingerprint:plan.stageFingerprint},{master,context:{auth,correlationId},workspace:receiptWorkspace});assert.equal(first.journalStatus,'SEALED_COMMIT_RECORDED');assert.equal(first.auditCount,1);assert.equal(await db.employee.count({where:{companyId}}),1);
  const scope={companyKey,companyCode,expectedCompanyId:companyId,source,before,expectedStageFingerprint:plan.stageFingerprint,actorId:user.id,correlationId};residual.scopes.push({...scope,workspace:receiptWorkspace});original.push({...scope,expectedAuditFingerprint:first.auditFingerprint});receipts.push(join(receiptWorkspace,correlationId+'.commit.json'));
  if(cutover){
   expectedTargets.push({companyKey,phase:'ADMITTED_STAGE_ONLY',targetFingerprint:plan.stage.afterFingerprint,remainingResidualCount:plan.deferredInsertCount});
   // Derive an independently expected partial fixture state from the original
   // plan, not from observed database data or a newly issued audit pin.
   const {stage}=reconstructSyntheticResidual({...scope,identity});
   physicalTargets.push({companyKey,targetFingerprint:masterTargetFingerprint(companyCode,stage,{identity,companyId})});
   stage.costCode.push({companyCode,costCode:'CC1',costName:'Deferred cost code',isActive:true});
   const predicted=assessSyntheticResidualState({...scope,identity,target:stage});assert.equal(predicted.status,'SYNTHETIC_RESIDUAL_TIEOUT');assert.equal(predicted.phase,'PARTIAL_RESIDUAL_MATCHED');partialTargets.push({companyKey,phase:predicted.phase,targetFingerprint:predicted.targetFingerprint,remainingResidualCount:predicted.remainingResidualCount});
   partialPhysicalTargets.push({companyKey,targetFingerprint:masterTargetFingerprint(companyCode,stage,{identity,companyId})});
  }
  const cash=await db.glAccount.create({data:{companyId,code:'CASH',name:'Cash',accountType:'ASSET'}}),equity=await db.glAccount.create({data:{companyId,code:'EQUITY',name:'Equity',accountType:'EQUITY'}}),period=await db.glPeriod.create({data:{companyId,startDate:new Date('2026-01-01'),endDate:new Date('2026-12-31')}}),rule=await db.glRuleRevision.create({data:{companyId,ruleCode:'SYNTHETIC',version:1,sourceType:'SYNTHETIC_GENERAL',evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY',syntheticMapping:{debitAccountIds:[cash.id],creditAccountIds:[equity.id]}}});
  const event='SYNTHETIC:'+randomUUID(),amount=9007199254740993n,rows=[{accountId:cash.id,projectId:project.id,side:'DEBIT',amountSatang:amount-1n},{accountId:cash.id,projectId:project.id,side:'DEBIT',amountSatang:1n},{accountId:equity.id,projectId:null,side:'CREDIT',amountSatang:amount}];
  // Synthetic journal setup only, exactly the existing owned fixture contract.
  const journalId=await db.$transaction(async tx=>{const j=await tx.glJournal.create({data:{companyId,periodId:period.id,ruleRevisionId:rule.id,sourceEventKey:event,sourceType:'SYNTHETIC_GENERAL',postingDate:new Date('2026-01-01'),actorUserId:user.id}});await tx.glJournalLine.createMany({data:rows.map((r,i)=>({...r,companyId,journalId:j.id,lineNo:i+1}))});await tx.glJournal.update({where:{id:j.id},data:{sealedAt:new Date()}});return j.id;},{isolationLevel:'Serializable'});
  const payload={sourceEventKey:event,currency:'THB',rows:[{accountCode:'CASH',projectCode:'P1',side:'DEBIT',satang:String(amount)},{accountCode:'EQUITY',projectCode:null,side:'CREDIT',satang:String(amount)}]},expectedSourceFingerprint=preflightOpeningBalanceSource(companyCode,payload).sourceFingerprint,mapping={companyId,accounts:[{accountCode:'CASH',accountId:cash.id},{accountCode:'EQUITY',accountId:equity.id}],projects:[{projectCode:'P1',projectId:project.id}]};
  const expectedTargetFingerprint=bindOpeningTargetPin({mode:'fingerprint',sourcePin:expectedSourceFingerprint,journalId,lines:rows.map((r,i)=>({lineNo:i+1,account:{code:i<2?'CASH':'EQUITY'},project:i<2?{projectCode:'P1'}:null,side:r.side,amountSatang:r.amountSatang}))}).targetFingerprint,o={url,identity,companyCode,payload,mapping,expectedSourceFingerprint,expectedTargetFingerprint,targetPinMode:'compare'};o.expectedMappingFingerprint=pinOwnedOpeningBalanceMapping(o);assert.ok(o.expectedMappingFingerprint);opening.scopes.push(o);
 }
 residual.expectedScopeFingerprint=pinOwnedResidualReadback({identity,scopes:original});opening.expectedPairFingerprint=pinMappedOpeningBalancePair(opening);
 const ap=pinSyntheticOnboardingAuthority({bindings:authority.bindings,snapshots:authority.source,side:'source'});assert.equal(ap.status,'SYNTHETIC_ONBOARDING_AUTHORITY_PINNED');authority.expectedSourceFingerprint=ap.fingerprint;authority.expectedMappingFingerprint=ap.mappingFingerprint;authority.expectedPhysicalMappingFingerprint=pinOwnedOnboardingMapping(authority);
 const dp=pinSyntheticDocumentOnboarding(documents);assert.equal(dp.status,'SYNTHETIC_DOCUMENT_TIEOUT_PINNED');documents.expectedSourceFingerprint=dp.sourceFingerprint;documents.expectedMappingFingerprint=dp.mappingFingerprint;documents.expectedScopeFingerprint=pinDocumentReadbackScope(documents);
 const onboarding={authority,documents};onboarding.expectedIntegratedFingerprint=pinIntegratedOnboarding(onboarding);const input={residual,onboarding,opening};input.expectedCompleteFingerprint=pinCompleteOnboardingReadback(input);assert.match(input.expectedCompleteFingerprint,/^[a-f0-9]{64}$/u);
 const snapshot=async()=>({suppliers:await db.supplier.findMany({orderBy:{id:'asc'}}),audit:await db.auditLog.findMany({orderBy:{id:'asc'}}),documents:await db.document.findMany({orderBy:{id:'asc'}}),members:await db.projectMember.findMany({orderBy:{id:'asc'}}),grants:await db.userRole.count(),lines:await db.glJournalLine.findMany({orderBy:{id:'asc'}})}),before=await snapshot(),run=x=>reconcileCompleteOnboardingReadback(x??input,{prisma:db});
 if(cutover){
  // R15-only: reuse fixture setup but do not rerun accepted R14 assertions.
  const manifest=structuredClone(input);delete manifest.residual.identity;delete manifest.residual.url;for(const s of manifest.residual.scopes)delete s.workspace;
  for(const s of [manifest.onboarding.authority,manifest.onboarding.documents,...manifest.opening.scopes]){delete s.identity;delete s.url;}delete manifest.onboarding.documents.workspace;
  manifest.expectedResidualTargets=expectedTargets;
  const env={...process.env,DATA_INTAKE_DOCUMENT_WORKSPACE:workspace,DATA_INTAKE_RECEIPT_WORKSPACES:JSON.stringify(Object.fromEntries(residual.scopes.map(s=>[s.companyKey,s.workspace])))};
  const cli=fileURLToPath(new URL('./data-onboarding-cutover-command-r15.mjs',import.meta.url));
  const command=(m,pin)=>{const raw=Buffer.from(JSON.stringify(m)),child=spawnSync(process.execPath,[cli,'--compare',pin],{input:raw,env,encoding:'utf8',timeout:120000,maxBuffer:1024*1024});assert.ok([0,1].includes(child.status),'cutover child did not complete');return {exit:child.status,receipt:JSON.parse(child.stdout)};};
  const commandV2=(m,pins,receiptOverride)=>{
   const source=Buffer.from(JSON.stringify(m)),physical=Buffer.from(JSON.stringify(receiptOverride??{version:'SYNTHETIC_MASTER_OWNED_TARGET_V2',sourceEnvelopeSha256:sha(source),targets:pins}));
   const raw=Buffer.from(JSON.stringify({sourceEnvelopeBase64:source.toString('base64'),physicalTargetReceiptBase64:physical.toString('base64')}));
   const child=spawnSync(process.execPath,[cli,'--compare-v2',sha(source),sha(physical)],{input:raw,env,encoding:'utf8',timeout:120000,maxBuffer:1024*1024});assert.ok([0,1].includes(child.status),'V2 cutover child did not complete');return {exit:child.status,receipt:JSON.parse(child.stdout)};
  };
  const next={...manifest,expectedResidualTargets:[expectedTargets[0],partialTargets[1]]},originalPin=sha(Buffer.from(JSON.stringify(manifest))),nextPin=sha(Buffer.from(JSON.stringify(next)));
  const exact=command(manifest,originalPin);assert.equal(exact.exit,0);assert.equal(exact.receipt.status,'SYNTHETIC_CUTOVER_SOURCE_RECONCILED');assert.equal(exact.receipt.canonicalAdaptersUsed,true);assert.equal(exact.receipt.remainingResidualRows,4);assert.equal(exact.receipt.residualRecoveryRequired,true);assert.equal(exact.receipt.cutoverAuthorized,false);assert.equal(exact.receipt.residualWriteProvenanceVerified,false);assert.deepEqual(await snapshot(),before);
  const exactV2=commandV2(manifest,physicalTargets);assert.equal(exactV2.exit,0);assert.equal(exactV2.receipt.status,'SYNTHETIC_CUTOVER_VARIANCE_RECONCILED');assert.equal(exactV2.receipt.canonicalAdaptersUsed,true);assert.equal(exactV2.receipt.cutoverState,'INCOMPLETE_RESIDUAL_RECOVERY_REQUIRED');assert.equal(exactV2.receipt.remainingResidualRows,4);assert.ok(exactV2.receipt.companies.every(c=>c.physicalTargetMatched&&!c.variance&&c.remainingByKind.employee===1&&c.remainingByKind.costCode===1));assert.equal(exactV2.receipt.cutoverAuthorized,false);assert.deepEqual(await snapshot(),before);
  const foreignPins=structuredClone(physicalTargets);foreignPins[1].targetFingerprint=physicalTargets[0].targetFingerprint;
  const foreign=commandV2(manifest,foreignPins);assert.equal(foreign.exit,1);assert.equal(foreign.receipt.companies[1].physicalTargetMatched,false);assert.equal(foreign.receipt.companies[1].logicalTargetMatched,true);assert.equal(foreign.receipt.automaticRepin,false);assert.deepEqual(await snapshot(),before);
  const wrong=command(manifest,'0'.repeat(64));assert.equal(wrong.exit,1);assert.equal(wrong.receipt.status,'HOLD');
  // Simulated independent partial residual progress in the disposable fixture,
  // NOT a command write or admitted deferred writer. No authority census drift.
  const scope=residual.scopes[1];const created=await db.costCode.create({data:{companyId:scope.expectedCompanyId,costCode:'CC1',costName:'Deferred cost code'}});
  const after=await snapshot();assert.deepEqual(after,before);
  const stale=command(manifest,originalPin);assert.equal(stale.exit,1);assert.equal(stale.receipt.status,'HOLD');assert.equal(stale.receipt.remainingResidualRows,undefined);
  const staleV2=commandV2(manifest,physicalTargets);assert.equal(staleV2.exit,1);assert.equal(staleV2.receipt.varianceCode,'TARGET_VARIANCE');assert.equal(staleV2.receipt.companies[0].variance,false);assert.equal(staleV2.receipt.companies[1].physicalTargetMatched,false);assert.equal(staleV2.receipt.companies[1].remainingByKind.costCode,0);assert.equal(staleV2.receipt.cutoverAuthorized,false);assert.deepEqual(await snapshot(),after);
  const matchedV2=commandV2(next,[physicalTargets[0],partialPhysicalTargets[1]]);assert.equal(matchedV2.exit,0);assert.equal(matchedV2.receipt.remainingResidualRows,3);assert.equal(matchedV2.receipt.automaticRepin,false);assert.equal(matchedV2.receipt.deferredWritesAuthorized,false);assert.equal(matchedV2.receipt.cutoverState,'INCOMPLETE_RESIDUAL_RECOVERY_REQUIRED');assert.deepEqual(await snapshot(),after);
  const matched=command(next,nextPin);assert.equal(matched.exit,0);assert.equal(matched.receipt.remainingResidualRows,3);assert.equal(matched.receipt.cutoverAuthorized,false);assert.equal(matched.receipt.deferredWritesAuthorized,false);
  assert.equal(await db.costCode.count({where:{companyId:scope.expectedCompanyId}}),1);assert.equal((await db.costCode.findUnique({where:{id:created.id}})).costName,'Deferred cost code');assert.deepEqual(await snapshot(),after);
  // An actual invalid residual record (not merely a different valid
  // progression) must identify the affected Company slot, without row values.
  await db.costCode.update({where:{id:created.id},data:{costName:'Synthetic changed value'}});
  const invalid=commandV2(next,[physicalTargets[0],partialPhysicalTargets[1]]);assert.equal(invalid.exit,1);assert.deepEqual(invalid.receipt.residualFailure,{companySlot:2,code:'RESIDUAL_TIEOUT_INVALID'});assert.equal(invalid.receipt.companies,undefined);assert.doesNotMatch(JSON.stringify(invalid.receipt),/Synthetic changed value|SYN_B|postgresql/);
  await db.costCode.update({where:{id:created.id},data:{costName:'Deferred cost code'}});
  const restoredPartial=commandV2(next,[physicalTargets[0],partialPhysicalTargets[1]]);assert.equal(restoredPartial.exit,0);assert.equal(restoredPartial.receipt.remainingResidualRows,3);
  // Restore the original independently planned disposable state explicitly in
  // the fixture, never in the cutover command. Retry the original byte pins.
  await db.costCode.delete({where:{id:created.id}});assert.equal(await db.costCode.count({where:{companyId:scope.expectedCompanyId}}),0);
  const recovered=commandV2(manifest,physicalTargets);assert.equal(recovered.exit,0);assert.equal(recovered.receipt.remainingResidualRows,4);assert.equal(recovered.receipt.automaticRepin,false);assert.equal(recovered.receipt.automaticRetry,false);assert.deepEqual(await snapshot(),before);
  console.log('DATA_R15_CUTOVER_SOURCE_NATIVE_PASS');return;
 }
 const positive=await run();assert.equal(positive.status,'SYNTHETIC_COMPOSITE_ONBOARDING_RECONCILED');assert.equal(positive.canonicalAdaptersUsed,true);assert.equal(positive.remainingResidualRows,2);assert.equal(positive.authorityDatasetPairs,12);assert.equal(positive.openingDimensionsMatched,4);assert.equal(positive.documentCount,2);assert.equal(positive.gl09GateClosed,false);assert.equal(positive.actualImport,false);assert.equal(positive.liveSessionVerified,false);assert.deepEqual(await snapshot(),before);
 const changed=structuredClone(input);changed.expectedCompleteFingerprint='0'.repeat(64);assert.equal((await run(changed)).status,'HOLD');
 await writeFile(files[1].file,Buffer.alloc(files[1].body.length,120));const badDoc=await run();assert.equal(badDoc.status,'HOLD');assert.equal(badDoc.residualTargets,undefined);await writeFile(files[1].file,files[1].body);
 // Alter a sealed receipt after the real second-Company audit read, before
 // the combined transaction returns. The timing seam never replaces a read.
 const saved=await readFile(receipts[1]),receipt=JSON.parse(saved);receipt.auditFingerprint='0'.repeat(64);let changedReceipt=false;
 const driftPrisma={$transaction:(fn,opt)=>db.$transaction(tx=>fn(new Proxy(tx,{get(target,key){if(key==='auditLog')return new Proxy(target.auditLog,{get(delegate,method){if(method==='findMany')return async q=>{const result=await delegate.findMany(q);if(q.where.companyId===residual.scopes[1].expectedCompanyId&&!changedReceipt){changedReceipt=true;await writeFile(receipts[1],JSON.stringify(receipt)+'\n');}return result;};const v=Reflect.get(delegate,method,delegate);return typeof v==='function'?v.bind(delegate):v;}});const v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v;}})),opt)};
 try{const lost=await reconcileCompleteOnboardingReadback(input,{prisma:driftPrisma});assert.equal(changedReceipt,true);assert.equal(lost.status,'HOLD');assert.equal(lost.journalReceiptsVerified,undefined);}finally{await writeFile(receipts[1],saved);}
 assert.equal((await run()).status,'SYNTHETIC_COMPOSITE_ONBOARDING_RECONCILED');assert.deepEqual(await snapshot(),before);console.log('DATA_R14_COMPOSITE_NATIVE_READBACK_PASS');
});
