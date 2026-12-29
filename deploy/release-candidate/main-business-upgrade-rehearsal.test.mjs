import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {assertCiTarget,assertMigrationDelta,assertPreserved,normalizeSchema,replaySchemaReference,capturePredecessorArchive,restorePredecessorArchive,schemaReplayDifferences,assertSchemaReferenceEquivalence,assertRestoredSnapshot,assertRestoredSchema,predecessor,requiredOperations} from './main-business-upgrade-rehearsal.mjs';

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
test('schema reference uses a fresh template0 database and the independent plain dump verbatim',()=>{
 const id='owned-container',name='erp_main_schema_'+'a'.repeat(32);
 const original='\\restrict A1\nCREATE TABLE t (x varchar CHECK (x::text = ANY ((ARRAY[\'A\'::varchar])::text[]))));\n\\unrestrict A1\n';
 const reference='CREATE TABLE t (x varchar CHECK (x::text = ANY (ARRAY[(\'A\'::varchar)::text])));\n';
 const calls=[];
 const docker=(args,input)=>{calls.push([args,input]);if(args.includes('pg_dump'))return reference;};
 assert.equal(replaySchemaReference(docker,id,name,original),reference);
 assert.deepEqual(calls,[
  [['exec',id,'createdb','-U','postgres','--template=template0',name],undefined],
  [['exec','-i',id,'psql','-Xq','-v','ON_ERROR_STOP=1','--single-transaction','-U','postgres','-d',name,'-f','-'],original],
  [['exec',id,'pg_dump','-U','postgres','--schema-only','-d',name],undefined],
 ]);
 assert.throws(()=>replaySchemaReference(docker,id,'erp_main_upgrade_'+'a'.repeat(32),original),/erp_main_schema/);
 assert.throws(()=>replaySchemaReference(docker,id,name,''),/sourceSchema/);
 let dumped=false;
 assert.throws(()=>replaySchemaReference(args=>{
  if(args.includes('psql'))throw Error('DDL replay failed');
  if(args.includes('pg_dump'))dumped=true;
 },id,name,original),/DDL replay failed/);
 assert.equal(dumped,false);
});
test('custom archive is private, nonempty and restored by filename with mandatory failure flags',()=>{
 const id='owned-container',token='a'.repeat(32),source='erp_main_upgrade_'+token,restore='erp_main_restore_'+token;
 const directory='/tmp/erp-f9-archive-'+token,archive=directory+'/predecessor.dump',calls=[];
 const docker=args=>calls.push(args);
 assert.equal(capturePredecessorArchive(docker,id,token,source),archive);
 restorePredecessorArchive(docker,id,token,restore,archive);
 assert.deepEqual(calls,[
  ['exec',id,'mkdir','-m','700',directory],
  ['exec',id,'pg_dump','-U','postgres','-Fc','-d',source,'-f',archive],
  ['exec',id,'test','-s',archive],
  ['exec',id,'pg_restore','-U','postgres','--exit-on-error','--single-transaction','-d',restore,archive],
 ]);
 assert.throws(()=>capturePredecessorArchive(docker,id,token,'other'),/erp_main_upgrade/);
 assert.throws(()=>restorePredecessorArchive(docker,id,token,source,archive),/erp_main_restore/);
 assert.throws(()=>restorePredecessorArchive(docker,id,token,restore,'/tmp/foreign.dump'),/erp-f9-archive/);
 assert.throws(()=>capturePredecessorArchive(args=>{if(args.includes('test'))throw Error('empty archive');},id,token,source),/empty archive/);
 assert.throws(()=>restorePredecessorArchive(()=>{throw Error('restore failed');},id,token,restore,archive),/restore failed/);
});
test('only pinned native source/reference differences are admitted; unrelated changes deny',()=>{
 const source="    CONSTRAINT c CHECK (((x > 1) AND (x < 3)) AND (x <> 2))\n";
 const reference="    CONSTRAINT c CHECK ((x > 1) AND (x < 3) AND (x <> 2))\n";
 assert.equal(schemaReplayDifferences(source,reference).count,1);
 assert.throws(()=>assertSchemaReferenceEquivalence(source,reference),/Unrecognized predecessor schema replay difference/);
 assert.throws(()=>schemaReplayDifferences(source,reference+'-- drift\n'),/inventory drift/);
 assert.throws(()=>schemaReplayDifferences('GRANT SELECT ON t TO user1;\n','GRANT ALL ON t TO user1;\n'),/Unexpected schema replay object change/);
});
test('restored row and migration history equality denies actual drift',()=>{
 const before={tables:{'public.t':{count:'1',digest:'original'}},history:{count:'1',digest:'history'},migrations:[{migration_name:'first',checksum:'pin'}]};
 assertRestoredSnapshot(before,structuredClone(before));
 const row=structuredClone(before);row.tables['public.t'].digest='changed';
 const history=structuredClone(before);history.migrations[0].checksum='changed';
 const absent=structuredClone(before);delete absent.tables['public.t'];
 for(const invalid of [row,history,absent])assert.throws(()=>assertRestoredSnapshot(before,invalid),/Restored predecessor rows\/history differ/);
});
test('restored schema comparison remains exact after the independent replay',()=>{
 const reference="CREATE TABLE t (x varchar CHECK (x::text = ANY (ARRAY[('A'::varchar)::text])));\nREVOKE ALL ON TABLE t FROM PUBLIC;\n";
 assertRestoredSchema('\\restrict A1\n'+reference+'\\unrestrict A1\n','\\restrict B2\n'+reference+'\\unrestrict B2\n');
 for(const drift of [
  reference.replace("'A'","'B'"),
  reference.replace('varchar CHECK','text CHECK'),
  reference.replace('REVOKE ALL','GRANT ALL'),
  reference.replace(' CHECK (x::text = ANY (ARRAY[(\'A\'::varchar)::text]))',''),
  reference+'CREATE INDEX unexpected ON t(x);\n',
  reference+'CREATE FUNCTION changed() RETURNS bool LANGUAGE sql AS $$ SELECT false $$;\n',
  reference+'CREATE TRIGGER changed AFTER INSERT ON t EXECUTE FUNCTION changed();\n',
 ])assert.throws(()=>assertRestoredSchema(reference,drift),/Restored predecessor schema differs/);
 assert.throws(()=>assertRestoredSchema('',''),/Empty schema dump/);
});
test('CI target must be exact hosted repository and reject ambient override routes',()=>{
 const env={GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',GITHUB_REPOSITORY:'threeswordz/cinder-grind',RELEASE_COMMIT:'a'.repeat(40)};
 assertCiTarget(env);
 for(const edit of [{GITHUB_ACTIONS:'false'},{RUNNER_ENVIRONMENT:'self-hosted'},{GITHUB_REPOSITORY:'other/repo'},{RELEASE_COMMIT:'main'},{DOCKER_HOST:'tcp://outside'},{XP_MIGRATION_DATABASE_URL:'other'}])assert.throws(()=>assertCiTarget({...env,...edit}));
 assert.equal(requiredOperations.length,11);
});
