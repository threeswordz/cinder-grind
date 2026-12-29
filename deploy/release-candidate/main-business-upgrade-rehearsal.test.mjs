import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {assertCiTarget,assertMigrationDelta,assertPreserved,normalizeSchema,predecessor,requiredOperations} from './main-business-upgrade-rehearsal.mjs';

const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
test('current main delta is additive and every migration blob is pinned',()=>{
 const lines=git('diff','--no-renames','--name-status',predecessor,'HEAD','--','apps/api/prisma/migrations').split('\n');
 const blob=p=>git('rev-parse','HEAD:'+p);
 assertMigrationDelta(lines,blob);
 assert.throws(()=>assertMigrationDelta(lines.slice(1),blob));
 assert.throws(()=>assertMigrationDelta(lines.concat('A\tapps/api/prisma/migrations/unapproved/migration.sql'),blob));
 assert.throws(()=>assertMigrationDelta(lines,p=>p===lines[0].slice(2)?'0'.repeat(40):blob(p)));
});
test('preservation holds on missing or changed historical rows and unexpected or populated new tables',()=>{
 const empty={count:'0',digest:createHash('sha256').update('').digest('hex')};
 const before={'public.old':{count:'1',digest:'before'}};
 const after={...before,'public.new':empty};
 assertPreserved(before,after,['new']);
 for(const invalid of [
  {'public.new':empty},
  {...after,'public.old':{count:'1',digest:'drift'}},
  {...after,'public.extra':empty},
  {...after,'public.new':{count:'1',digest:'unexpected'}},
 ])assert.throws(()=>assertPreserved(before,invalid,['new']));
});
test('schema normalization removes only random pg_dump restriction lines',()=>{
 const canonical='CREATE TABLE t (id integer);\n';
 assert.equal(normalizeSchema('\\restrict ABC123\n'+canonical+'\\unrestrict ABC123\n'),canonical);
 assert.notEqual(normalizeSchema(canonical.replace('integer','text')),canonical);
});
test('CI target must be exact hosted repository and reject ambient override routes',()=>{
 const env={GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',GITHUB_REPOSITORY:'threeswordz/cinder-grind',RELEASE_COMMIT:'a'.repeat(40)};
 assertCiTarget(env);
 for(const edit of [{GITHUB_ACTIONS:'false'},{RUNNER_ENVIRONMENT:'self-hosted'},{GITHUB_REPOSITORY:'other/repo'},{RELEASE_COMMIT:'main'},{DOCKER_HOST:'tcp://outside'},{XP_MIGRATION_DATABASE_URL:'other'}])assert.throws(()=>assertCiTarget({...env,...edit}));
 assert.equal(requiredOperations.length,11);
});
