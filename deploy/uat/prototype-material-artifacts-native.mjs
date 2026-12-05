// CI-only build-custody proof on a fresh local clone of the pinned app source.
// No services, actors, DB, migrations or browser scenarios are run here.
import assert from 'node:assert/strict';
import {mkdtemp,appendFile,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {SOURCE,API,safeEnvironment} from './prototype-actors.mjs';
import {verifyMaterialArtifacts,artifactInventory,compareArtifactInventories} from './prototype-material-artifacts.mjs';
const execute=promisify(execFile);
import {copyHistoricalArtifactDependencies,assertHistoricalDependencyPath,prismaPaths,sharedCompiler} from './prototype-material-artifact-dependencies.mjs';
async function native(){
  assert.equal(process.platform,'linux');assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.versions.node,'24.21.0');
  const root=fileURLToPath(new URL('../../',import.meta.url)),temporary=await mkdtemp(join(tmpdir(),'erp-artifact-native-')),
    checkout=join(temporary,'checkout');
  async function run(exe,args,cwd,env=safeEnvironment()){
    return execute(exe,args,{cwd,env,timeout:180000,killSignal:'SIGKILL',maxBuffer:2097152});
  }
  let phase='CLONE';console.log('MATERIAL_ARTIFACT_FIXTURE_PHASE='+phase);
  try{
    await run('git',['clone','--shared','--no-checkout',root,checkout],root);
    await run('git',['checkout','--detach',SOURCE],checkout);
    phase='HISTORICAL_DEPENDENCIES';console.log('MATERIAL_ARTIFACT_FIXTURE_PHASE='+phase);
    const historical=await copyHistoricalArtifactDependencies(root,checkout);
    // The current generated client has a nullable PurchaseOrder.projectId;
    // historical code requires string. Generate from the pinned historical
    // schema in this owned copy, never in the current workspace.
    const current=await prismaPaths(root);
    for(const path of Object.values(historical))await assertHistoricalDependencyPath(checkout,path);
    const activeSchema=await readFile(current.schema);
    const expectedSchema=await readFile(join(checkout,'apps/api/prisma/schema.prisma'));
    phase='HISTORICAL_PRISMA_GENERATE';console.log('MATERIAL_ARTIFACT_FIXTURE_PHASE='+phase);
    await run(process.execPath,[historical.cli,'generate','--schema','prisma/schema.prisma'],join(checkout,'apps/api'),
      {...safeEnvironment(),PRISMA_GENERATE_SKIP_AUTOINSTALL:'true'});
    const generated=await prismaPaths(checkout);
    for(const path of Object.values(generated))await assertHistoricalDependencyPath(checkout,path);
    assert.deepEqual(await readFile(generated.schema),expectedSchema,'historical generated schema must match pinned source');
    assert.deepEqual(await readFile(current.schema),activeSchema,'active generated schema must remain unchanged');
    const tsc=await sharedCompiler(root,checkout,'apps/api');
    const vite=await sharedCompiler(root,checkout,'apps/web');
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
