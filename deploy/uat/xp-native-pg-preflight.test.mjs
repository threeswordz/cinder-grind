import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,writeFileSync,rmSync,chmodSync,symlinkSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {resolveXpNativePgBin as resolve} from './xp-native-pg-preflight.mjs';
const names=['postgres','initdb','pg_isready','createdb','psql'];
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'xp-pg-preflight-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const write=(name,version='17.11')=>writeFileSync(join(root,name),"#!/bin/sh\nprintf '%s\\n' '"+name+' (PostgreSQL) '+version+"'\n",{mode:0o700});
 for(const n of names)write(n);
 return {root,write,run:()=>resolve({requested:root,uid:12345})};
}
test('all exact-version disposable binary stubs are probed, including distro suffix and physical directory',t=>{
 const f=fixture(t);f.write('psql','17.11 (Debian 17.11-0+deb13u1)');assert.equal(f.run(),realpathSync(f.root));
 const alias=f.root+'-alias';symlinkSync(f.root,alias);t.after(()=>rmSync(alias,{force:true}));assert.equal(resolve({requested:alias,uid:12345}),realpathSync(f.root));
});
test('version prefix is insufficient: patch mismatch or malformed text denies',t=>{
 const f=fixture(t);for(const v of ['17.110','17.10','17.11beta','17.11 extra','18.0']){f.write('postgres',v);assert.throws(f.run,/HOLD/);}
});
test('missing or nonexecutable companion binaries deny',t=>{
 const f=fixture(t);rmSync(join(f.root,'initdb'));assert.throws(f.run);f.write('initdb');chmodSync(join(f.root,'createdb'),0o600);assert.throws(f.run);
});
test('root, relative directory and injected line breaks deny before binary execution',t=>{
 const f=fixture(t);let count=0;const command=()=>{count++;return f.root;};
 for(const [requested,uid] of [[f.root,0],[f.root,-1],['relative',123],[f.root+'\n',123]])assert.throws(()=>resolve({requested,uid,command}),/HOLD/);
 assert.equal(count,0);
});
