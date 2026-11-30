import { PrismaClient } from '@prisma/client';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {assertXpDatabasePair,assertXpDatabaseDistinct,xpRecoveryFingerprint}=require('../dist/authorization/xp-database-pair.js');
const mode=process.argv[2];
if(mode==='fingerprint'){
 if(!process.env.DATABASE_URL){console.error('XP_DATABASE_PAIR_HOLD');process.exit(1);}
 const client=new PrismaClient({datasourceUrl:process.env.DATABASE_URL});
 try{console.log(await xpRecoveryFingerprint(client));}catch{console.error('XP_DATABASE_PAIR_HOLD');process.exitCode=1;}
 finally{await client.$disconnect();}
}else{
if(!['before-migrate','after-migrate','restore-drill'].includes(mode)||!process.env.XP_MIGRATION_DATABASE_URL||!process.env.DATABASE_URL||
 (mode==='restore-drill'&&(process.env.RESTORE_ENVIRONMENT!=='drill'||!process.env.XP_SOURCE_DATABASE_URL||!process.env.XP_EXPECTED_RESTORE_IDENTITY_SHA256))){
 console.error('XP_DATABASE_PAIR_HOLD');process.exit(1);
}
const migration=new PrismaClient({datasourceUrl:process.env.XP_MIGRATION_DATABASE_URL});
const runtime=new PrismaClient({datasourceUrl:process.env.DATABASE_URL});
const source=mode==='restore-drill'?new PrismaClient({datasourceUrl:process.env.XP_SOURCE_DATABASE_URL}):null;
try{
 if(source){
  await assertXpDatabaseDistinct(source,migration);
  await assertXpDatabaseDistinct(source,runtime);
 }
 await assertXpDatabasePair(migration,runtime,mode!=='before-migrate',mode==='restore-drill'?process.env.XP_EXPECTED_RESTORE_IDENTITY_SHA256:undefined);
 console.log(JSON.stringify({status:'XP_DATABASE_PAIR_PASS',phase:mode,fullSecurityAdmission:false}));
}catch{
 console.error('XP_DATABASE_PAIR_HOLD');process.exitCode=1;
}finally{
 await Promise.allSettled([migration.$disconnect(),runtime.$disconnect(),...(source?[source.$disconnect()]:[])]);
}
}
