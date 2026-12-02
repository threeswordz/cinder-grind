// Disposable-only worker. No network listener, generic signing entry or owner login.
import { createRequire } from 'node:module';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isIP } from 'node:net';
import { resolve, sep } from 'node:path';
const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
require('reflect-metadata');
const {ForbiddenException}=require('@nestjs/common');
const {PrismaService}=require('./dist/prisma/prisma.service.js');
const {AuthorizationService}=require('./dist/authorization/authorization.service.js');
const {ProjectScopeService}=require('./dist/authorization/project-scope.service.js');
const {ProjectAccessService}=require('./dist/projects/project-access.service.js');
const {LocalDocumentStorage}=require('./dist/documents/local-document-storage.service.js');
const {executeXpSignedRootCheck}=require('./dist/authorization/xp-signed-check-executor.js');
function hold(){throw Error('XP_SIGNED_CHECK_FIXTURE_HOLD');}
const marker=process.env.XP_TEST_IDENTITY??'';
const url=new URL(process.env.DATABASE_URL??'postgresql://invalid.invalid/');
const serverAddress=process.env.XP_TEST_PODMAN_SERVER_ADDR??'127.0.0.1';
if(process.env.NODE_ENV!=='test'||process.env.XP_TEST_SIGNED_CHECK_ONLY!=='YES'||
 !/^[0-9a-f]{32}$/.test(marker)||url.protocol!=='postgresql:'||url.hostname!=='127.0.0.1'||
 url.username!=='xp_fixture_check_writer'||url.pathname!=='/receiving_'+marker||url.search!=='?schema=public'||
 isIP(serverAddress)!==4||serverAddress==='0.0.0.0'||!process.env.STORAGE_ROOT||!process.env.XP_CHECK_KEY_FILE||
 process.env.XP_MIGRATION_DATABASE_URL!==undefined)hold();
const db=new PrismaService();
let key;
try{
 await db.$connect();
 const rows=await db.$queryRaw`SELECT current_database() AS name,current_setting('xp_fixture.identity',true) AS identity,
  inet_server_addr()=CAST(${serverAddress} AS inet) AS "serverMatches",session_user::text AS login`;
 if(rows.length!==1||rows[0]?.name!=='receiving_'+marker||rows[0]?.identity!==marker||rows[0]?.serverMatches!==true||
   rows[0]?.login!=='xp_fixture_check_writer')hold();
 const keyPath=resolve(process.env.XP_CHECK_KEY_FILE), storage=await realpath(process.env.STORAGE_ROOT);
 if(await realpath(keyPath)!==keyPath||keyPath===storage||keyPath.startsWith(storage+sep))hold();
 const file=await open(keyPath,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const st=await file.stat();if(!st.isFile()||st.size!==32||(st.mode&0o777)!==0o600||st.uid!==process.getuid())hold();
  key=await file.readFile();if(key.length!==32)hold();
 }finally{await file.close();}
 const chunks=[];let size=0;
 for await(const chunk of process.stdin){size+=chunk.length;if(size>8192)hold();chunks.push(chunk);}
 const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 const fields=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===names.length&&names.every(name=>Object.hasOwn(value,name));
 if(!fields(input,['companyId','sessionToken','csrfToken','childId','command'])||
  !fields(input.command,['requestKey','expectedRootVersion','reason']))hold();
 const access=new ProjectAccessService(db,new ProjectScopeService(new AuthorizationService()));
 const local=new LocalDocumentStorage();
 await executeXpSignedRootCheck(db,access,{read:k=>local.read(k)},
  {targetId:process.env.XP_CHECK_TARGET_ID,keyId:process.env.XP_CHECK_KEY_ID,writerRole:'xp_fixture_check_writer',key},
  {companyId:input.companyId,sessionToken:input.sessionToken,csrfToken:input.csrfToken},input.childId,input.command);
 console.log('XP_SIGNED_CHECK_WORKER_COMMITTED');
}catch(error){
 if(error instanceof ForbiddenException||(error?.code==='P2010'&&String(error?.meta?.code)==='42501'&&
   String(error?.meta?.message).includes('XP_CHECK_CAPABILITY_DENIED'))){
  console.log('XP_SIGNED_CHECK_WORKER_DENIED');process.exitCode=3;
 }else{
  const safe=v=>typeof v==='string'&&/^[A-Z0-9_]{1,32}$/.test(v)?v:'UNAVAILABLE';
  console.log('XP_SIGNED_CHECK_WORKER_HOLD '+safe(error?.code)+' '+safe(String(error?.meta?.code??'')));process.exitCode=1;
 }
}finally{if(key)key.fill(0);await db.$disconnect();}
