import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,rm,readFile,realpath,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,relative} from 'node:path';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {copyHistoricalArtifactDependencies,assertHistoricalDependencyPath,prismaPaths,sharedCompiler} from '../uat/prototype-material-artifact-dependencies.mjs';
const compiler=createRequire(new URL('../../apps/api/package.json',import.meta.url)).resolve('typescript/bin/tsc');
async function setup(t){
 const root=await mkdtemp(join(tmpdir(),'erp-artifact-deps-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const active=join(root,'active'),historical=join(root,'historical');
 for(const dir of [active,historical])for(const sub of ['','apps/api','apps/web']){
  await mkdir(join(dir,sub),{recursive:true});await writeFile(join(dir,sub,'package.json'),'{}');
 }
 const store=join(active,'node_modules','.pnpm');
 const client=join(store,'@prisma+client@6.19.3_prisma@6.19.3','node_modules','@prisma','client');
 const generated=join(store,'@prisma+client@6.19.3_prisma@6.19.3','node_modules','.prisma','client');
 const cli=join(store,'prisma@6.19.3','node_modules','prisma');
 const ordinary=join(store,'ordinary@1','node_modules','ordinary');
 const typescript=join(store,'typescript@5.9.3','node_modules','typescript');
 const vite=join(store,'vite@8.3.1','node_modules','vite');
 for(const dir of [client,generated,join(cli,'build'),ordinary,join(store,'node_modules','@prisma'),join(active,'apps/api/node_modules/@prisma'),join(active,'apps/web/node_modules'),join(typescript,'bin'),join(vite,'bin')])await mkdir(dir,{recursive:true});
 await writeFile(join(client,'package.json'),JSON.stringify({name:'@prisma/client',main:'default.js',types:'default.d.ts'}));
 await writeFile(join(client,'default.js'),"module.exports=require('.prisma/client/default');\n");
 await writeFile(join(client,'default.d.ts'),"export * from '.prisma/client/default';\n");
 await writeFile(join(generated,'default.js'),'module.exports={historical:false};\n');
 await writeFile(join(generated,'default.d.ts'),'export type PurchaseOrder = {projectId:string|null};\n');
 await writeFile(join(generated,'schema.prisma'),'current nullable schema');
 await writeFile(join(cli,'package.json'),JSON.stringify({name:'prisma',main:'build/index.js'}));
 await writeFile(join(cli,'build/index.js'),'// simulated generator\n');
 await writeFile(join(ordinary,'package.json'),JSON.stringify({name:'ordinary',main:'index.js'}));
 await writeFile(join(ordinary,'index.js'),'module.exports=123;\n');
 await writeFile(join(typescript,'package.json'),'{}');
 await writeFile(join(typescript,'bin/tsc'),'// simulated tool');
 await writeFile(join(vite,'package.json'),'{}');
 await writeFile(join(vite,'bin/vite.js'),'// simulated tool');
 const link=async(from,to)=>symlink(relative(dirname(to),from),to);
 await link(typescript,join(active,'apps/api/node_modules/typescript'));
 await link(vite,join(active,'apps/web/node_modules/vite'));
 await link(client,join(active,'apps/api/node_modules/@prisma/client'));
 await link(cli,join(active,'apps/api/node_modules/prisma'));
 await link(ordinary,join(active,'apps/api/node_modules/ordinary'));
 await link(client,join(store,'node_modules/@prisma/client'));
 await link(cli,join(store,'node_modules/prisma'));
 await link(ordinary,join(active,'apps/web/node_modules/ordinary'));
 return {active,historical,client,generated,cli,ordinary,store,typescript,vite};
}
test('selective pnpm overlay isolates both Prisma virtual packages and shares ordinary dependency bytes',async t=>{
 const {active,historical,generated,ordinary,store,typescript,vite}=await setup(t);
 const paths=await copyHistoricalArtifactDependencies(active,historical);
 const current=await prismaPaths(active);
 for(const key of Object.keys(paths)){
  await assertHistoricalDependencyPath(historical,paths[key]);
  const a=await lstat(current[key]),b=await lstat(paths[key]);
  assert.ok(a.dev!==b.dev||a.ino!==b.ino,'Prisma files must not be active hardlinks');
 }
 const requireHistorical=createRequire(join(historical,'apps/api/package.json'));
 assert.equal(await realpath(requireHistorical.resolve('ordinary')),join(ordinary,'index.js'));
 assert.equal(await realpath(join(historical,'node_modules/.pnpm/ordinary@1')),join(store,'ordinary@1'));
 assert.equal(await sharedCompiler(active,historical,'apps/api'),join(typescript,'bin/tsc'));
 assert.equal(await sharedCompiler(active,historical,'apps/web'),join(vite,'bin/vite.js'));
 await writeFile(paths.schema,'historical non-null schema');
 await writeFile(join(dirname(paths.generated),'default.d.ts'),'export type PurchaseOrder = {projectId:string};\n');
 assert.equal(await readFile(join(generated,'schema.prisma'),'utf8'),'current nullable schema');
 assert.equal(await readFile(join(generated,'default.d.ts'),'utf8'),'export type PurchaseOrder = {projectId:string|null};\n');
 for(const dir of [active,historical])await writeFile(join(dir,'apps/api/check.ts'),"import {PurchaseOrder} from '@prisma/client';\ndeclare const row: PurchaseOrder;\ndeclare function access(id:string):void;\naccess(row.projectId);\n");
 const args=['--noEmit','--strict','--moduleResolution','node','--skipLibCheck','check.ts'];
 assert.throws(()=>execFileSync(process.execPath,[compiler,...args],{cwd:join(active,'apps/api'),stdio:'pipe'}),e=>e.status===2&&e.stdout.toString().includes('TS2345'));
 execFileSync(process.execPath,[compiler,...args],{cwd:join(historical,'apps/api'),stdio:'pipe'});
});
test('refuses escaping direct pnpm links',async t=>{
 const {active,historical}=await setup(t);
 await symlink('/tmp',join(active,'apps/api/node_modules/escape'));
 await assert.rejects(copyHistoricalArtifactDependencies(active,historical),e=>e.safeCode==='MATERIAL_ARTIFACT_DEPENDENCY_ESCAPE');
});
test('refuses preexisting destinations without changing them',async t=>{
 const {active,historical}=await setup(t);
 const dir=join(historical,'node_modules');await mkdir(dir);await writeFile(join(dir,'sentinel'),'unchanged');
 await assert.rejects(copyHistoricalArtifactDependencies(active,historical),e=>e.safeCode==='MATERIAL_ARTIFACT_DEPENDENCY_DESTINATION_EXISTS');
 assert.equal(await readFile(join(dir,'sentinel'),'utf8'),'unchanged');
});
test('refuses a generated client outside its own virtual package',async t=>{
 const {active,historical,generated,ordinary}=await setup(t);
 await rm(generated,{recursive:true});await mkdir(join(ordinary,'.prisma/client'),{recursive:true});
 await writeFile(join(ordinary,'.prisma/client/default.js'),'module.exports={};\n');
 await writeFile(join(ordinary,'.prisma/client/schema.prisma'),'wrong package');
 await symlink(join(ordinary,'.prisma/client'),generated);
 await assert.rejects(copyHistoricalArtifactDependencies(active,historical),e=>e.safeCode==='MATERIAL_ARTIFACT_DEPENDENCY_LAYOUT');
});

test('rejects a different compiler even if it exists inside historical checkout',async t=>{
 const {active,historical}=await setup(t);
 await copyHistoricalArtifactDependencies(active,historical);
 const link=join(historical,'apps/api/node_modules/typescript');
 await rm(link);await mkdir(join(link,'bin'),{recursive:true});
 await writeFile(join(link,'package.json'),'{}');await writeFile(join(link,'bin/tsc'),'different compiler');
 await assert.rejects(sharedCompiler(active,historical,'apps/api'),e=>e.safeCode==='MATERIAL_ARTIFACT_TOOLCHAIN_CHANGED');
});
