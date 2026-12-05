import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const here=fileURLToPath(new URL('.',import.meta.url));
const release='a'.repeat(40),setId='synthetic-set',deployment='SYNTHETIC';
async function fixture(count,expected,fn){const root=await mkdtemp(join(tmpdir(),'recovery-count-integration-'));try{
 const src=join(root,'src'),set=join(root,'set');await mkdir(src);await mkdir(set);for(let i=0;i<count;i++)await writeFile(join(src,'doc-'+i),'synthetic');
 const archive=join(set,'documents.tar.gz');const tar=spawnSync('tar',['--create','--gzip','--file='+archive,'--directory='+src,'.'],{encoding:'utf8',timeout:10000});assert.equal(tar.status,0,tar.stderr);
 await writeFile(join(set,'database.dump'),'synthetic-not-a-real-database-dump');await writeFile(join(set,'RECOVERY-SET.READY'),setId+'\n');
 if(expected===0)await writeFile(join(set,'source-evidence.json'),'{}');
 const env={PATH:process.env.PATH,DATABASE_URL:'postgresql://synthetic@127.0.0.1/synthetic',RECOVERY_SET_ID:setId,RECOVERY_CREATED_AT:'2026-12-03T00:00:00Z',RELEASE_COMMIT:release,STORAGE_DEPLOYMENT_ID:deployment,POSTGRES_SERVER_VERSION:'17.11',PG_DUMP_VERSION:'synthetic',RECOVERY_DOCUMENT_FILE_COUNT:String(expected),...(expected===0?{RECOVERY_EMPTY_LOCAL_STORE:'uat-empty-local-v1'}:{})};
 const created=spawnSync(process.execPath,[join(here,'manifest.mjs'),'create',set],{env,encoding:'utf8',timeout:10000});assert.equal(created.status,0,created.stderr);
 const run=()=>spawnSync('bash',[join(here,'verify-recovery-set.sh'),set],{env:{PATH:process.env.PATH,EXPECTED_RECOVERY_RELEASE_COMMIT:release,EXPECTED_STORAGE_DEPLOYMENT_ID:deployment},encoding:'utf8',timeout:10000});await fn({run,set,archive});
 }finally{await rm(root,{recursive:true,force:true});}}
test('actual manifest and archive wrapper accepts correct populated count without modifying artifacts',()=>fixture(2,2,async({run,set,archive})=>{const manifest=await readFile(join(set,'manifest.json')),bytes=await readFile(archive);const v=run();assert.equal(v.status,0,v.stderr);assert.match(v.stdout,/file count verified/);assert.deepEqual(await readFile(join(set,'manifest.json')),manifest);assert.deepEqual(await readFile(archive),bytes);}));
test('matching manifest hashes do not rescue incorrect populated or empty document count',async()=>{for(const [count,expected] of [[2,1],[1,0],[0,1]])await fixture(count,expected,async({run})=>{const v=run();assert.equal(v.status,1);assert.match(v.stdout,/Recovery set synthetic-set verified/);assert.match(v.stderr,/file count does not match manifest/);});});
test('legacy explicitly evidenced empty set succeeds, while hash tampering fails first',()=>fixture(0,0,async({run,archive})=>{assert.equal(run().status,0);await writeFile(archive,'tampered');const v=run();assert.equal(v.status,1);assert.match(v.stderr,/documents.tar.gz does not match manifest evidence/);}));
