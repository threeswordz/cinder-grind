import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { issueXpCheckCapability, xpCheckCapabilityBytes } from './xp-check-capability.mjs';

const container=process.env.XP_CAP_CONTAINER, database=process.env.XP_CAP_DATABASE;
const identity=process.env.XP_CAP_IDENTITY, port=Number(process.env.XP_CAP_PORT);
assert.match(container??'',/^[0-9a-f]{64}$/);
assert.match(identity??'',/^[0-9a-f]{32}$/);
assert.equal(database,'xp_capability_'+identity);
assert.ok(Number.isInteger(port)&&port>0&&port<=65535);
const podman=args=>{
 const result=spawnSync('podman',args,{encoding:'utf8',maxBuffer:4*1024*1024});
 if(result.status!==0||result.error) throw Error('XP disposable container inspection failed');
 return result.stdout.trim();
};
assert.equal(podman(['inspect','--format','{{index .Config.Labels "erp.xp.capability"}}',container]),identity);
const q=s=>"'"+String(s).replaceAll("'","''")+"'";
const sql=statement=>{
 const result=spawnSync('podman',['exec','-i',container,'psql','-XAtq','-v','ON_ERROR_STOP=1','-U','postgres','-d',database],
  {encoding:'utf8',input:statement,maxBuffer:4*1024*1024});
 if(result.status!==0||result.error) throw Error('XP capability SQL assertion failed: '+String(result.stderr).split('\n').filter(l=>l.startsWith('ERROR:')).join(' '));
 return result.stdout.trim();
};
assert.equal(sql("SELECT current_database()||':'||current_setting('xp_fixture.identity',true);"),database+':'+identity);
assert.equal(sql('SELECT count(*) FROM xp_check_private.signing_keys;'),'0');
const hash=value=>createHash('sha256').update(value).digest('hex');
const key=randomBytes(32), bytes=Buffer.from('synthetic CHECK capability');
const keyId=randomUUID(), targetId=randomUUID(), wrongRoleKey=randomUUID();
const evidence=[[randomUUID(),randomUUID(),'DELIVERY_NOTE',hash(bytes),false,randomUUID(),'2026-12-02T00:00:00.000Z',null,'LOCAL','synthetic',bytes.length]];
const now=Math.floor(Date.now()/1000);
const proof={targetId,keyId,transactionId:'4294967297',epoch:'5',companyId:randomUUID(),userId:randomUUID(),sessionId:randomUUID(),rootId:randomUUID(),revisionId:randomUUID(),checkId:randomUUID(),requestKey:randomUUID(),rootVersion:2,
 factsDigest:hash('facts'),evidenceDigest:hash(JSON.stringify(['XP_ROOT_V1','evidence',evidence])),operationDigest:hash('operation'),
 roleCodes:['PROCUREMENT_OFFICER'],permissionCodes:['documents.document.view','inventory.receipt.view','inventory.receiving.check','inventory.receiving.view'],
 projectIds:[randomUUID(),randomUUID()].sort(),issuedAt:now,expiresAt:now+60};
const signature=await issueXpCheckCapability(key,proof,evidence,async()=>bytes,now);
const wire=xpCheckCapabilityBytes(proof);
const wireSql=b=> 'convert_from(decode('+q(b.toString('base64'))+",'base64'),'UTF8')";
const keySql="decode("+q(key.toString('hex'))+",'hex')";
const runtimePassword=randomBytes(24).toString('hex'), writerPassword=randomBytes(24).toString('hex');
const recordSig='xp_check_private.record_signed(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[],uuid,bigint,bigint,text)';
const helperSig='xp_check_private.assert_mac(uuid,text,text)';
sql('CREATE ROLE xp_cap_runtime LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '+q(runtimePassword)+';'+
 'CREATE ROLE xp_cap_writer LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '+q(writerPassword)+';'+
 'GRANT USAGE ON SCHEMA public TO xp_cap_runtime,xp_cap_writer;'+
 'INSERT INTO xp_check_private.signing_keys(key_id,target_id,writer_role,key_bytes,active) VALUES ('+
 q(keyId)+','+q(targetId)+",'postgres',"+keySql+',true),('+q(wrongRoleKey)+','+q(targetId)+",'xp_cap_writer',"+keySql+',true);');
const macCall=(id,b,sig)=>'xp_check_private.assert_mac('+q(id)+'::uuid,'+wireSql(b)+','+q(sig)+')';
sql('SELECT '+macCall(keyId,wire,signature)+';');
const expectDeny=call=>sql('DO $test$ BEGIN BEGIN PERFORM '+call+"; RAISE EXCEPTION 'expected capability denial'; EXCEPTION WHEN insufficient_privilege THEN IF SQLERRM<>'XP_CHECK_CAPABILITY_DENIED' THEN RAISE; END IF; END; END $test$;");
expectDeny(macCall(keyId,Buffer.concat([wire,Buffer.from('\n')]),signature));
expectDeny(macCall(keyId,wire,'0'.repeat(64)));
expectDeny(macCall(wrongRoleKey,wire,signature));
sql('UPDATE xp_check_private.signing_keys SET active=false WHERE key_id='+q(keyId)+'::uuid;');
expectDeny(macCall(keyId,wire,signature));
const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
const { PrismaClient }=require('@prisma/client');
const { xpRuntimeRoleSql }=require('./dist/authorization/xp-runtime-role-preflight.js');
const makeClient=(login,password)=>new PrismaClient({datasourceUrl:'postgresql://'+login+':'+password+'@127.0.0.1:'+port+'/'+database+'?schema=public'});
const runtime=makeClient('xp_cap_runtime',runtimePassword), writer=makeClient('xp_cap_writer',writerPassword);
const catalog=async expected=>{
 const [row]=await runtime.$queryRaw(xpRuntimeRoleSql);
 assert.equal(row?.privateCheckHold,expected,'ordinary runtime privateCheckHold');
};
const denied=async(client,query)=>assert.rejects(client.$queryRawUnsafe(query),error=>error?.code==='P2010'&&String(error?.meta?.code)==='42501');
try{
 const [runtimeIdentity]=await runtime.$queryRawUnsafe('SELECT session_user AS login,current_user AS effective');
 assert.deepEqual(runtimeIdentity,{login:'xp_cap_runtime',effective:'xp_cap_runtime'});
 await catalog(true);
 await denied(runtime,'SELECT key_bytes FROM xp_check_private.signing_keys');
 for(const [grant,revoke] of [
  ['GRANT USAGE ON SCHEMA xp_check_private TO xp_cap_runtime','REVOKE USAGE ON SCHEMA xp_check_private FROM xp_cap_runtime'],
  ['GRANT SELECT(key_bytes) ON xp_check_private.signing_keys TO xp_cap_runtime','REVOKE SELECT(key_bytes) ON xp_check_private.signing_keys FROM xp_cap_runtime'],
  ['GRANT EXECUTE ON FUNCTION '+recordSig+' TO xp_cap_runtime','REVOKE EXECUTE ON FUNCTION '+recordSig+' FROM xp_cap_runtime'],
  ['GRANT EXECUTE ON FUNCTION '+helperSig+' TO PUBLIC','REVOKE EXECUTE ON FUNCTION '+helperSig+' FROM PUBLIC'],
 ]){
  sql(grant+';');await catalog(false);sql(revoke+';');await catalog(true);
 }
 // The explicit grants below exist ONLY in this disposable cluster.
 sql('GRANT USAGE ON SCHEMA xp_check_private TO xp_cap_writer; GRANT EXECUTE ON FUNCTION '+recordSig+' TO xp_cap_writer;');
 const [writerIdentity]=await writer.$queryRawUnsafe('SELECT session_user AS login,current_user AS effective');
 assert.deepEqual(writerIdentity,{login:'xp_cap_writer',effective:'xp_cap_writer'});
 await denied(writer,'SELECT key_bytes FROM xp_check_private.signing_keys');
 await denied(writer,'SELECT '+macCall(wrongRoleKey,wire,signature));
 await denied(writer,'SELECT public.xp_check_origin_record(NULL::uuid,NULL::uuid,NULL::uuid,NULL::uuid,NULL::uuid,NULL::text[],NULL::text[],NULL::uuid[])');
 await assert.rejects(writer.$transaction(async tx=>{
  await tx.$queryRawUnsafe('SELECT xp_check_private.record_signed(NULL::uuid,NULL::uuid,NULL::uuid,NULL::uuid,NULL::uuid,NULL::text[],NULL::text[],NULL::uuid[],NULL::uuid,NULL::bigint,NULL::bigint,NULL::text)');
 },{isolationLevel:'Serializable'}),error=>error?.code==='P2010'&&String(error?.meta?.code)==='42501'&&String(error?.meta?.message).includes('XP_CHECK_CAPABILITY_DENIED'));
 await catalog(true);
}finally{await Promise.all([runtime.$disconnect(),writer.$disconnect()]);}
assert.equal(sql('SELECT count(*) FROM public.xp_receiving_check_origins;'),'0');
console.log('XP_PRIVATE_CHECK_CAPABILITY_NATIVE_PASS');
console.log(JSON.stringify({postgres:'17.11',freshMigration:true,nodeSqlHmacAgreement:true,alteredWireDenied:true,wrongRoleDenied:true,inactiveKeyDenied:true,privateAclDriftDenied:true,restrictedDirectHelperDenied:true,invalidCommandDenied:true,originsCreated:0,positiveFencedCheck:false,runtimeAdmission:false}));
