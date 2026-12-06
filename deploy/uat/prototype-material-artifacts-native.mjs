// CI-only build-custody proof on a fresh local clone of the pinned app source.
// No services, actors, DB, migrations or browser scenarios are run here.
import assert from 'node:assert/strict';
import {mkdtemp,appendFile,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {promisify} from 'node:util';
import {SOURCE,API,safeEnvironment} from './prototype-actors.mjs';
import {verifyMaterialArtifacts,artifactInventory,compareArtifactInventories} from './prototype-material-artifacts.mjs';
const execute=promisify(execFile);
import {assertHistoricalDependencyPath,prismaPaths} from './prototype-material-artifact-dependencies.mjs';
import {verifySchemaBytes} from './prototype-material-schema-proof.mjs';
async function native(){
  assert.equal(process.platform,'linux');assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.versions.node,'24.21.0');
  const root=fileURLToPath(new URL('../../',import.meta.url)),temporary=await mkdtemp(join(tmpdir(),'erp-artifact-native-')),
    checkout=join(temporary,'checkout');
  async function run(exe,args,cwd,env=safeEnvironment(),timeout=180000){
    return execute(exe,args,{cwd,env,timeout,killSignal:'SIGKILL',maxBuffer:2097152});
  }
  let phase='CLONE';console.log('MATERIAL_ARTIFACT_FIXTURE_PHASE='+phase);
  try{
    await run('git',['clone','--shared','--no-checkout',root,checkout],root);
    await run('git',['checkout','--detach',SOURCE],checkout);
    // Use the exact historical lockfile in an owned, independent install.
    // The Owner's bounded Linux control completed normal historical generation;
    // do not reuse mutable generated state or a different dependency graph.
    const current=await prismaPaths(root);
    const activeSchema=await readFile(current.schema);
    const expectedSchema=await readFile(join(checkout,'apps/api/prisma/schema.prisma'));
    const env={...safeEnvironment(),CI:'true',PRISMA_GENERATE_SKIP_AUTOINSTALL:'true',
      DATABASE_URL:'postgresql://synthetic:synthetic@127.0.0.1:1/synthetic'};
    phase='HISTORICAL_FROZEN_INSTALL';console.log('MATERIAL_ARTIFACT_FIXTURE_PHASE='+phase);
    assert.equal((await run('pnpm',['--version'],checkout,env)).stdout.trim(),'12.6.0');
    await run('pnpm',['install','--frozen-lockfile','--store-dir',join(temporary,'store')],checkout,env,600000);
    assert.equal((await run('git',['status','--porcelain'],checkout)).stdout.trim(),'');
    const apiRequire=createRequire(join(checkout,'apps/api/package.json'));
    const webRequire=createRequire(join(checkout,'apps/web/package.json'));
    for(const [req,name,version] of [[apiRequire,'prisma','6.19.3'],[apiRequire,'@prisma/client','6.19.3'],
      [apiRequire,'typescript','5.9.3'],[webRequire,'vite','8.3.1']]){
      const path=req.resolve(name+'/package.json');
      await assertHistoricalDependencyPath(checkout,path);
      assert.equal(req(name+'/package.json').version,version);
    }
    phase='HISTORICAL_PRISMA_GENERATE';console.log('MATERIAL_ARTIFACT_FIXTURE_PHASE='+phase);
    await run('pnpm',['--filter','@construction-erp/api','prisma:generate'],checkout,env,300000);
    console.log('MATERIAL_ARTIFACT_HISTORICAL_GENERATION_EXIT_PASS');
    phase='HISTORICAL_SCHEMA_READBACK';console.log('MATERIAL_ARTIFACT_FIXTURE_PHASE='+phase);
    const generated=await prismaPaths(checkout);
    for(const path of Object.values(generated))await assertHistoricalDependencyPath(checkout,path);
    verifySchemaBytes(await readFile(current.schema),activeSchema,'MATERIAL_ARTIFACT_ACTIVE_SCHEMA_CHANGED');
    verifySchemaBytes(await readFile(join(checkout,'apps/api/prisma/schema.prisma')),expectedSchema,'MATERIAL_ARTIFACT_HISTORICAL_SOURCE_CHANGED');
    // Run 47556728905 proved that the historical Prisma generator emits
    // the official formatter's bytes, not the original unformatted source.
    // Recompute that expectation from a fresh owned copy of the pinned source.
    // Never format the tracked source or the generated client, and never
    // substitute a previously observed generated hash for this comparison.
    const actualSchema=await readFile(generated.schema);
    const formattedSource=join(temporary,'source.formatted.prisma');
    await writeFile(formattedSource,expectedSchema,{flag:'wx',mode:0o600});
    phase='HISTORICAL_SCHEMA_CANONICAL_FORMAT';console.log('MATERIAL_ARTIFACT_FIXTURE_PHASE='+phase);
    await run('pnpm',['--filter','@construction-erp/api','exec','prisma','format','--schema',formattedSource],checkout,env);
    await run('pnpm',['--filter','@construction-erp/api','exec','prisma','validate','--schema',join(checkout,'apps/api/prisma/schema.prisma')],checkout,env);
    await run('pnpm',['--filter','@construction-erp/api','exec','prisma','validate','--schema',generated.schema],checkout,env);
    verifySchemaBytes(await readFile(join(checkout,'apps/api/prisma/schema.prisma')),expectedSchema,'MATERIAL_ARTIFACT_HISTORICAL_SOURCE_CHANGED');
    verifySchemaBytes(await readFile(generated.schema),actualSchema,'MATERIAL_ARTIFACT_HISTORICAL_CLIENT_CHANGED');
    verifySchemaBytes(await readFile(current.schema),activeSchema,'MATERIAL_ARTIFACT_ACTIVE_SCHEMA_CHANGED');
    verifySchemaBytes(actualSchema,await readFile(formattedSource),'MATERIAL_ARTIFACT_HISTORICAL_SCHEMA_MISMATCH');
    assert.equal((await run('git',['status','--porcelain'],checkout)).stdout.trim(),'');
    console.log('MATERIAL_ARTIFACT_HISTORICAL_SCHEMA_PROOF=PRISMA_FORMATTED_EXACT_BYTES');
    const tsc=apiRequire.resolve('typescript/bin/tsc');
    const vite=join(webRequire.resolve('vite/package.json'),'../bin/vite.js');
    for(const path of [tsc,vite])await assertHistoricalDependencyPath(checkout,path);
    phase='HISTORICAL_API_BUILD';console.log('MATERIAL_ARTIFACT_FIXTURE_PHASE='+phase);
    await run(process.execPath,[tsc,'-p','tsconfig.build.json','--incremental','false','--noEmitOnError'],join(checkout,'apps/api'),
      {...safeEnvironment(),NODE_ENV:'production'});
    phase='HISTORICAL_WEB_BUILD';console.log('MATERIAL_ARTIFACT_FIXTURE_PHASE='+phase);
    await run(process.execPath,[vite,'build','--configLoader','native'],join(checkout,'apps/web'),
      {...safeEnvironment(),NODE_ENV:'production',VITE_API_BASE_URL:API});
    phase='ARTIFACT_VERIFICATION';console.log('MATERIAL_ARTIFACT_FIXTURE_PHASE='+phase);
    const proof=await verifyMaterialArtifacts(checkout);
    assert.equal(proof.status,'MATERIAL_API_WEB_ARTIFACT_BYTES_VERIFIED');assert.ok(proof.api.files>100&&proof.web.files>1);
    assert.equal(proof.existingBuildsModified,false);assert.equal(proof.runtimeRestarted,false);
    // Corrupt an actual nested compiled module, not index.html. The complete
    // inventory detects it using the already established expected byte set.
    phase='TAMPER_PROBE';console.log('MATERIAL_ARTIFACT_FIXTURE_PHASE='+phase);
    const expected=await artifactInventory(resolve(checkout,'apps/api/dist'));
    await appendFile(join(checkout,'apps/api/dist/auth/auth.guard.js'),'\n// simulated artifact drift\n');
    assert.throws(()=>compareArtifactInventories([],expected),e=>e.safeCode==='MATERIAL_COMPILED_ARTIFACT_MISMATCH');
    const changed=await artifactInventory(resolve(checkout,'apps/api/dist'));
    assert.throws(()=>compareArtifactInventories(changed,expected),e=>e.safeCode==='MATERIAL_COMPILED_ARTIFACT_MISMATCH');
    console.log('MATERIAL_ARTIFACT_NATIVE_PASS: complete pinned-source API/web emission matches fresh isolated outputs; nested API drift refused; no live build/process/DB modified. Not Mac loaded-memory or dependency-installation attestation.');
  }catch(e){
    if(e.evidence)console.error('MATERIAL_ARTIFACT_SCHEMA_EVIDENCE='+JSON.stringify(e.evidence));
    if(/^[A-Z0-9_]+$/.test(e.safeCode??''))throw e;
    throw Object.assign(new Error(),{safeCode:'MATERIAL_ARTIFACT_FIXTURE_'+phase+'_FAILED'});
  }finally{
    assert.ok(resolve(temporary).startsWith(resolve(tmpdir())+'/erp-artifact-native-'));
    console.log('MATERIAL_ARTIFACT_FIXTURE_PHASE=CLEANUP');
    try{await execute('rm',['-rf','--',temporary],{cwd:root,env:safeEnvironment(),timeout:120000,killSignal:'SIGKILL',maxBuffer:2097152});}
    catch{throw Object.assign(new Error('MATERIAL_ARTIFACT_FIXTURE_CLEANUP_FAILED'),{safeCode:'MATERIAL_ARTIFACT_FIXTURE_CLEANUP_FAILED'});}
  }
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  await native().catch(e=>{console.error('MATERIAL_ARTIFACT_NATIVE_FAILED: '+(/^[A-Z0-9_]+$/.test(e.safeCode??'')?e.safeCode:'BUILD_OR_INVENTORY_FAILED'));process.exitCode=1;});
