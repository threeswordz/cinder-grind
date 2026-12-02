import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,mkdir,writeFile,chmod,symlink,rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {inspectSecretPath} from './sec04-secret-path-preflight.mjs';
async function fixture(t){const dir=await mkdtemp(join(process.getuid()===0?'/root':homedir(),'erp-sec04-r2-'));t.after(()=>rm(dir,{recursive:true,force:true}));const parent=join(dir,'private');await mkdir(parent,{mode:0o700});const file=join(parent,'fixture.env');await writeFile(file,'synthetic credential only',{mode:0o600});return {dir,parent,file};}
test('trusted ancestor chain and restrictive file mode pass metadata only',async t=>{const {file}=await fixture(t);const out=await inspectSecretPath(file);assert.equal(out.status,'PATH_METADATA_CHECK_PASSED');assert.ok(out.ancestorsChecked>=3);assert.equal(out.contentsRead,false);assert.equal(out.effectiveAclVerified,false);assert.equal(out.descriptorPinned,false);assert.equal(out.productionAuthorized,false);});
test('group/other writable parent is denied even if file is owner-only',async t=>{const {parent,file}=await fixture(t);for(const mode of [0o770,0o707,0o1777]){await chmod(parent,mode);assert.ok((await inspectSecretPath(file)).gaps.includes('ANCESTOR_GROUP_OR_OTHER_WRITABLE'));}});
test('intermediate symlink is rejected rather than following it',async t=>{const {dir,parent}=await fixture(t);const alias=join(dir,'alias');await symlink(parent,alias);const out=await inspectSecretPath(join(alias,'fixture.env'));assert.ok(out.gaps.includes('ANCESTOR_NOT_REGULAR_DIRECTORY'));});
test('missing ancestor, noncanonical path and invalid owner fail closed',async t=>{const {dir,file}=await fixture(t);assert.ok((await inspectSecretPath(join(dir,'missing','fixture.env'))).gaps.includes('ANCESTOR_METADATA_UNAVAILABLE'));assert.ok((await inspectSecretPath(dir+'/private/../private/fixture.env')).gaps.includes('CANONICAL_ABSOLUTE_FILE_REQUIRED'));assert.ok((await inspectSecretPath(file,-1)).gaps.includes('OWNER_UID_REQUIRED'));});
test('existing file mode guard remains effective after trusted ancestor walk',async t=>{const {file}=await fixture(t);await chmod(file,0o644);assert.ok((await inspectSecretPath(file)).gaps.includes('OWNER_ONLY_FILE_MODE_REQUIRED'));});
