import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,rm,chmod,link,readFile,readlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {artifactInventory,compareArtifactInventories,verifyMaterialArtifacts} from '../uat/prototype-material-artifacts.mjs';
import {copyHistoricalArtifactDependencies,assertHistoricalDependencyPath} from '../uat/prototype-material-artifacts-native.mjs';

test('compiled inventory binds every filename and byte; extra, missing and modified bundles are refused',async t=>{
  const root=await mkdtemp(join(tmpdir(),'erp-artifact-unit-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'assets'));await writeFile(join(root,'index.html'),'actual build');
  await writeFile(join(root,'assets','app.js'),'actual bundle');
  const expected=await artifactInventory(resolve(root));
  assert.equal(compareArtifactInventories(expected,expected).files,2);
  for(const changed of [expected.slice(1),[...expected,['extra.js',1,'a'.repeat(64)]],
    expected.map((r,i)=>i?[r[0],r[1],'b'.repeat(64)]:r),expected.map((r,i)=>i?['renamed.js',...r.slice(1)]:r)])
    assert.throws(()=>compareArtifactInventories(changed,expected),e=>e.safeCode==='MATERIAL_COMPILED_ARTIFACT_MISMATCH');
});
test('links, shared writable files and multiply linked bundles cannot pass artifact inventory',async t=>{
  for(const kind of ['symlink','writable','hardlink']){
    const root=await mkdtemp(join(tmpdir(),'erp-artifact-unit-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const file=join(root,'main.js');await writeFile(file,'compiled bytes');
    if(kind==='symlink')await symlink(file,join(root,'alias.js'));
    if(kind==='writable')await chmod(file,0o666);
    if(kind==='hardlink')await link(file,join(root,'alias.js'));
    await assert.rejects(artifactInventory(resolve(root)),e=>e.safeCode==='MATERIAL_ARTIFACT_UNSAFE_ENTRY');
  }
});
test('artifact helper cannot accept an unbound checkout before invoking a compiler',async()=>{
  await assert.rejects(verifyMaterialArtifacts('relative-checkout'),e=>e.safeCode==='MATERIAL_ARTIFACT_PATH_INVALID');
});

test('historical artifact fixture copies pnpm links and isolates generated client writes',async t=>{
  const root=await mkdtemp(join(tmpdir(),'erp-artifact-deps-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const active=join(root,'active'),historical=join(root,'historical');
  for(const dir of [active,historical])for(const sub of ['','apps/api','apps/web'])await mkdir(join(dir,sub),{recursive:true});
  const source=join(active,'node_modules','.pnpm','client','node_modules','.prisma','client');
  await mkdir(source,{recursive:true});
  await writeFile(join(source,'schema.prisma'),'current nullable schema');
  for(const sub of ['apps/api','apps/web'])await mkdir(join(active,sub,'node_modules'),{recursive:true});
  const rel='../../../node_modules/.pnpm/client/node_modules/.prisma/client';
  await symlink(rel,join(active,'apps/api/node_modules/generated'));
  await copyHistoricalArtifactDependencies(active,historical);
  const copy=join(historical,'apps/api/node_modules/generated/schema.prisma');
  assert.equal(await readlink(join(historical,'apps/api/node_modules/generated')),rel);
  await assertHistoricalDependencyPath(historical,copy);
  await writeFile(copy,'historical non-null schema');
  assert.equal(await readFile(copy,'utf8'),'historical non-null schema');
  assert.equal(await readFile(join(source,'schema.prisma'),'utf8'),'current nullable schema');
  await assert.rejects(assertHistoricalDependencyPath(historical,join(source,'schema.prisma')),e=>e.safeCode==='MATERIAL_ARTIFACT_DEPENDENCY_ESCAPE');
});
test('historical artifact fixture refuses links escaping the owned checkout',async t=>{
  const root=await mkdtemp(join(tmpdir(),'erp-artifact-deps-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const active=join(root,'active'),historical=join(root,'historical');
  for(const sub of ['','apps/api','apps/web']){
    await mkdir(join(active,sub,'node_modules'),{recursive:true});
    await mkdir(join(historical,sub),{recursive:true});
  }
  await symlink(join(active,'node_modules'),join(active,'apps/api/node_modules/escape'));
  await assert.rejects(copyHistoricalArtifactDependencies(active,historical),e=>e.safeCode==='MATERIAL_ARTIFACT_DEPENDENCY_ESCAPE');
});
