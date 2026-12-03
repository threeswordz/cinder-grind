import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,writeFile,readFile,symlink,link,mkdir,truncate,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {scanHrCustodyInventory as scan} from './hr-custody-inventory.ts';
async function fixture(work){const dir=await realpath(await mkdtemp(path.join(tmpdir(),'hr-r4-inventory-')));try{await work(dir);}finally{await rm(dir,{recursive:true,force:true});}}
test('canonical storage inventory hashes real binary bytes, ignores non-object sentinels and never changes content',()=>fixture(async dir=>{
  const key=randomUUID(),bytes=Buffer.from([0,1,255,128,10]);
  await writeFile(path.join(dir,key),bytes);await writeFile(path.join(dir,'.construction-erp-storage-ready'),'synthetic');
  assert.deepEqual(await scan(dir),[{key,checksum:createHash('sha256').update(bytes).digest('hex'),size:bytes.length}]);
  assert.deepEqual(await readFile(path.join(dir,key)),bytes);
}));
test('UUID-named symlink or directory causes a fail-closed inventory, not a missing reference',()=>fixture(async dir=>{
  const target=path.join(dir,'sentinel'),alias=path.join(dir,randomUUID());await writeFile(target,'do not follow');await symlink(target,alias);
  await assert.rejects(scan(dir),/HR_CUSTODY_INVENTORY_HOLD/);await rm(alias);
  await mkdir(path.join(dir,randomUUID()));await assert.rejects(scan(dir),/HR_CUSTODY_INVENTORY_HOLD/);
  assert.equal(await readFile(target,'utf8'),'do not follow');
}));
test('hardlinked object, oversized sparse file and symlink root are held without deleting bytes',()=>fixture(async dir=>{
  const file=path.join(dir,randomUUID()),alias=path.join(dir,'alias');await writeFile(file,'original');await link(file,alias);
  await assert.rejects(scan(dir),/HR_CUSTODY_INVENTORY_HOLD/);await rm(alias);
  await truncate(file,64*1024*1024+1);await assert.rejects(scan(dir),/HR_CUSTODY_INVENTORY_HOLD/);
  const nested=path.join(dir,'nested');await mkdir(nested);await symlink(nested,path.join(dir,'rootAlias'));
  await assert.rejects(scan(path.join(dir,'rootAlias')),/HR_CUSTODY_INVENTORY_HOLD/);
}));
