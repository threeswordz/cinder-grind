// CI-only build-custody proof on a fresh local clone of the pinned app source.
// No services, actors, DB, migrations or browser scenarios are run here.
import assert from 'node:assert/strict';
import {mkdtemp,cp,rm,appendFile,realpath,readFile,readdir,readlink,lstat} from 'node:fs/promises';
import {join,resolve,relative,isAbsolute,sep,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {SOURCE,API,safeEnvironment} from './prototype-actors.mjs';
import {verifyMaterialArtifacts,artifactInventory,compareArtifactInventories} from './prototype-material-artifacts.mjs';
const execute=promisify(execFile);
const demand=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{safeCode:code});};
const inside=(root,path)=>{const rel=relative(root,path);return rel!==''&&!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep);};
export async function assertHistoricalDependencyPath(checkout,path){
  demand(inside(await realpath(checkout),await realpath(path)),'MATERIAL_ARTIFACT_DEPENDENCY_ESCAPE');
  return path;
}
// Copy the already-installed, audited CI toolchain without sharing writable
// Prisma generation state. Preserve pnpm relative symlinks; do not resolve
// them back into the active workspace or reinstall historical dependencies.
export async function copyHistoricalArtifactDependencies(root,checkout){
  const target=await realpath(checkout);
  for(const sub of ['','apps/api','apps/web']){
    const source=join(root,sub,'node_modules'),dest=join(target,sub,'node_modules');
    demand((await lstat(source)).isDirectory(),'MATERIAL_ARTIFACT_DEPENDENCY_DIRECTORY_REQUIRED');
    await cp(source,dest,{recursive:true,dereference:false,verbatimSymlinks:true,force:false,errorOnExist:true});
    await assertHistoricalDependencyPath(target,dest);
  }
  for(const sub of ['','apps/api','apps/web']){
    const dir=join(target,sub,'node_modules');
    for(const entry of await readdir(dir,{recursive:true,withFileTypes:true})){
      if(!entry.isSymbolicLink())continue;
      const path=join(entry.parentPath,entry.name),link=await readlink(path);
      demand(!isAbsolute(link)&&inside(target,resolve(dirname(path),link)),'MATERIAL_ARTIFACT_DEPENDENCY_ESCAPE');
    }
  }
}
async function prismaPaths(checkout){
  const requireApi=createRequire(join(checkout,'apps/api/package.json'));
  const client=requireApi.resolve('@prisma/client/package.json');
  const generated=createRequire(client).resolve('.prisma/client/default');
  const cli=join(dirname(requireApi.resolve('prisma/package.json')),'build/index.js');
  return {client,generated,cli,schema:join(dirname(generated),'schema.prisma')};
}
async function native(){
  assert.equal(process.platform,'linux');assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.versions.node,'24.21.0');
  const root=fileURLToPath(new URL('../../',import.meta.url)),temporary=await mkdtemp(join(tmpdir(),'erp-artifact-native-')),
    checkout=join(temporary,'checkout');
  async function run(exe,args,cwd,env=safeEnvironment()){
    return execute(exe,args,{cwd,env,timeout:180000,maxBuffer:2097152});
  }
  let phase='CLONE';
  try{
    await run('git',['clone','--shared','--no-checkout',root,checkout],root);
    await run('git',['checkout','--detach',SOURCE],checkout);
    phase='HISTORICAL_DEPENDENCIES';
    await copyHistoricalArtifactDependencies(root,checkout);
    // The current generated client has a nullable PurchaseOrder.projectId;
    // historical code requires string. Generate from the pinned historical
    // schema in this owned copy, never in the current workspace.
    const current=await prismaPaths(root),historical=await prismaPaths(checkout);
    for(const path of Object.values(historical))await assertHistoricalDependencyPath(checkout,path);
    const activeSchema=await readFile(current.schema);
    const expectedSchema=await readFile(join(checkout,'apps/api/prisma/schema.prisma'));
    phase='HISTORICAL_PRISMA_GENERATE';
    await run(process.execPath,[historical.cli,'generate','--schema','prisma/schema.prisma'],join(checkout,'apps/api'),
      {...safeEnvironment(),PRISMA_GENERATE_SKIP_AUTOINSTALL:'true'});
    const generated=await prismaPaths(checkout);
    for(const path of Object.values(generated))await assertHistoricalDependencyPath(checkout,path);
    assert.deepEqual(await readFile(generated.schema),expectedSchema,'historical generated schema must match pinned source');
    assert.deepEqual(await readFile(current.schema),activeSchema,'active generated schema must remain unchanged');
    const requireApi=createRequire(join(checkout,'apps/api/package.json')),requireWeb=createRequire(join(checkout,'apps/web/package.json'));
    const tsc=await assertHistoricalDependencyPath(checkout,requireApi.resolve('typescript/bin/tsc'));
    const vite=await assertHistoricalDependencyPath(checkout,join(requireWeb.resolve('vite/package.json'),'../bin/vite.js'));
    phase='HISTORICAL_API_BUILD';
    await run(process.execPath,[tsc,'-p','tsconfig.build.json','--incremental','false','--noEmitOnError'],join(checkout,'apps/api'),
      {...safeEnvironment(),NODE_ENV:'production'});
    phase='HISTORICAL_WEB_BUILD';
    await run(process.execPath,[vite,'build','--configLoader','native'],join(checkout,'apps/web'),
      {...safeEnvironment(),NODE_ENV:'production',VITE_API_BASE_URL:API});
    phase='ARTIFACT_VERIFICATION';
    const proof=await verifyMaterialArtifacts(checkout);
    assert.equal(proof.status,'MATERIAL_API_WEB_ARTIFACT_BYTES_VERIFIED');assert.ok(proof.api.files>100&&proof.web.files>1);
    assert.equal(proof.existingBuildsModified,false);assert.equal(proof.runtimeRestarted,false);
    // Corrupt an actual nested compiled module, not index.html. The complete
    // inventory detects it using the already established expected byte set.
    phase='TAMPER_PROBE';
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
    await rm(temporary,{recursive:true,force:true});
  }
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  await native().catch(e=>{console.error('MATERIAL_ARTIFACT_NATIVE_FAILED: '+(/^[A-Z0-9_]+$/.test(e.safeCode??'')?e.safeCode:'BUILD_OR_INVENTORY_FAILED'));process.exitCode=1;});
