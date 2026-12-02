import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const script=fileURLToPath(new URL('./verify-documents-archive.sh',import.meta.url));
// Small synthetic USTAR builder: allows deliberately conflicting names that
// a normal directory traversal cannot create. Never extracts these archives.
function archive(entries){const chunks=[];for(const [name,type='0'] of entries){
 const h=Buffer.alloc(512),data=type==='5'?Buffer.alloc(0):Buffer.from('synthetic');
 h.write(name,0,100);h.write('0000600\0',100);h.write('0000000\0',108);h.write('0000000\0',116);h.write(data.length.toString(8).padStart(11,'0')+'\0',124);h.write('00000000000\0',136);h.fill(32,148,156);h.write(type,156);h.write('ustar\0',257);h.write('00',263);
 h.write(h.reduce((a,b)=>a+b,0).toString(8).padStart(6,'0')+'\0 ',148);chunks.push(h,data,Buffer.alloc((512-data.length%512)%512));
 }return gzipSync(Buffer.concat([...chunks,Buffer.alloc(1024)]));}
async function check(entries,count){const dir=await mkdtemp(join(tmpdir(),'erp-unique-'));try{const file=join(dir,'documents.tar.gz');await writeFile(file,archive(entries));return spawnSync('bash',[script,file,String(count)],{encoding:'utf8',timeout:5000});}finally{await rm(dir,{recursive:true,force:true});}}
test('unique root, sentinel, UUID file and nested objects verify',async()=>{const v=await check([['./','5'],['./.construction-erp-storage-ready'],['./a','5'],['./a/doc'],['a/other'],['12345678-1234-4234-8234-123456789abc']],4);assert.equal(v.status,0,v.stderr);assert.match(v.stdout,/unique object paths verified/);});
test('duplicate regular path with matching manifest member count is held',async()=>{const v=await check([['same'],['same']],2);assert.equal(v.status,1);assert.match(v.stderr,/duplicate, aliased or ambiguous/);});
test('dot prefix, directory repetition and case aliases are held',async()=>{for(const entries of [[['one'],['./one']],[['dir/','5'],['./dir','5']],[['File'],['file']],[['A/x'],['a/y']],[['a//b']],[['a/./b']]]){const count=entries.filter(x=>x[1]!=='5').length;const v=await check(entries,count);assert.equal(v.status,1,JSON.stringify(entries));assert.match(v.stderr,/duplicate, aliased or ambiguous/);}});
test('file ancestor and directory-file collisions hold regardless of member order',async()=>{for(const entries of [[['a'],['a/b']],[['a/b'],['a']],[['a','5'],['a']],[['a'],['a','5']]]){const v=await check(entries,entries.filter(x=>x[1]!=='5').length);assert.equal(v.status,1);assert.match(v.stderr,/duplicate, aliased or ambiguous/);}});
test('newline, backslash and non-ASCII names cannot be interpreted ambiguously',async()=>{for(const name of ['a\nb','a\\b','ไทย']){const v=await check([[name]],1);assert.equal(v.status,1);assert.match(v.stderr,/duplicate, aliased or ambiguous/);}});
