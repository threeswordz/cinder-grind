import { ForbiddenException } from '@nestjs/common';
import { resolve } from 'node:path';
import type { PrismaService } from '../prisma/prisma.service';
import type { ProjectAccessService } from '../projects/project-access.service';
import type { DocumentStorage } from '../documents/document-storage';
import { withXpCheckCredentials, type XpAuthorityReadTransaction } from './xp-authority-transaction';
import { recordXpSignedRootCheck, type XpRootCheckCommand, type XpSignedCheckOrigin } from './xp-root-binding';

// Dormant isolated worker entry. The process bootstrap must own these
// credentials, the read-only document adapter and the dedicated DB login.
// Never expose this function as a generic signer or mount in AppModule.
export type XpCheckWorkerConfig=Readonly<{targetId:string;keyId:string;writerRole:string;key:Buffer}>;
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function deny():never{throw new ForbiddenException({code:'XP_CHECK_CAPABILITY_DENIED',detail:'Current verified receiving evidence is required.'});}
const codecPath=resolve(__dirname,'../../../../deploy/security/xp-check-capability.mjs');
type SignCodec={issueXpCheckCapability(key:Buffer,proof:Record<string,unknown>,evidence:readonly unknown[],read:(key:string)=>Promise<Buffer>,now:number):Promise<string>};

// The actual login, not an HTTP-provided role name, must be a standalone
// restricted non-owner. No superuser, role switching, trigger bypass,
// direct origin helper or signing key table access is accepted.
async function assertWriter(context:XpAuthorityReadTransaction, expected:string):Promise<void>{
 const rows=await context.tx.$queryRaw<{login:string;safe:boolean}[]>`
  SELECT session_user::text AS login,
   session_user=current_user AND current_setting('session_replication_role')='origin'
   AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=session_user AND rolcanlogin
    AND NOT(rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
   AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname<>session_user AND pg_catalog.pg_has_role(session_user,r.oid,'MEMBER'))
   AND NOT pg_catalog.has_parameter_privilege(session_user,'session_replication_role','SET')
   AND NOT pg_catalog.has_parameter_privilege(session_user,'session_replication_role','ALTER SYSTEM')
   AND NOT pg_catalog.has_database_privilege(session_user,current_database(),'CREATE')
   AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_database d WHERE d.datname=current_database() AND pg_catalog.pg_has_role(session_user,d.datdba,'MEMBER'))
   AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname IN ('public','xp_check_private')
      AND (pg_catalog.pg_has_role(session_user,n.nspowner,'MEMBER') OR pg_catalog.has_schema_privilege(session_user,n.oid,'CREATE')))
   AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname IN ('public','xp_check_private') AND pg_catalog.pg_has_role(session_user,c.relowner,'MEMBER'))
   AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname IN ('public','xp_check_private') AND pg_catalog.pg_has_role(session_user,p.proowner,'MEMBER'))
   AND NOT EXISTS (
     SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='public' AND c.relkind IN ('r','p','v','f','m') AND (
       pg_catalog.has_table_privilege(session_user,c.oid,'UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
       OR pg_catalog.has_any_column_privilege(session_user,c.oid,'REFERENCES')
       OR (c.relname NOT IN ('xp_root_checks','xp_child_verified_bindings','receiving_delivery_events','audit_logs')
           AND pg_catalog.has_any_column_privilege(session_user,c.oid,'INSERT'))
       OR EXISTS (
         SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
         AND pg_catalog.has_column_privilege(session_user,c.oid,a.attnum,'UPDATE')
         AND NOT (
           (c.relname IN ('purchase_orders','documents') AND a.attname='updated_at')
           OR (c.relname='xp_delivery_roots' AND a.attname IN ('status','version'))
           OR (c.relname='receiving_deliveries' AND
               a.attname IN ('status','version','checked_by_user_id','checked_at','check_note','updated_at'))
         )
       )
     )
   )
   AND NOT pg_catalog.has_function_privilege(session_user,'public.xp_check_origin_record(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[])','EXECUTE')
   AND NOT pg_catalog.has_function_privilege(session_user,'xp_check_private.assert_mac(uuid,text,text)','EXECUTE')
   AND pg_catalog.has_function_privilege(session_user,'xp_check_private.record_signed(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[],uuid,bigint,bigint,text)','EXECUTE')
   AND NOT pg_catalog.has_function_privilege(session_user,'xp_check_private.record_signed(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[],uuid,bigint,bigint,text)','EXECUTE WITH GRANT OPTION')
   AND NOT pg_catalog.has_table_privilege(session_user,'xp_check_private.signing_keys','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
   AND NOT pg_catalog.has_any_column_privilege(session_user,'xp_check_private.signing_keys','SELECT,INSERT,UPDATE,REFERENCES')
   AND NOT pg_catalog.has_table_privilege(session_user,'public.xp_receiving_check_origins','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
   AND NOT pg_catalog.has_any_column_privilege(session_user,'public.xp_receiving_check_origins','INSERT,UPDATE,REFERENCES') AS safe`;
 if(rows.length!==1||rows[0]?.login!==expected||rows[0].safe!==true)deny();
}

async function signedOrigin(context:XpAuthorityReadTransaction,proof:XpSignedCheckOrigin,config:XpCheckWorkerConfig,storage:Pick<DocumentStorage,'read'>){
 const {auth,tx,epoch}=context;
 const rows=await tx.$queryRaw<{transactionId:string;now:bigint}[]>`
   SELECT pg_current_xact_id()::text AS "transactionId",floor(extract(epoch FROM clock_timestamp()))::bigint AS now`;
 if(rows.length!==1||typeof rows[0]?.now!=='bigint')deny();
 const now=Number(rows[0].now);
 if(!Number.isSafeInteger(now)||now<0)deny();
 const roles=[...new Set(auth.roleCodes)].sort(), permissions=[...new Set(auth.permissions)].sort(), projects=[...proof.projectIds];
 const claims={targetId:config.targetId,keyId:config.keyId,transactionId:rows[0].transactionId,epoch:String(epoch),
   companyId:auth.companyId,userId:auth.userId,sessionId:auth.sessionId,rootId:proof.rootId,revisionId:proof.revisionId,
   checkId:proof.checkId,requestKey:proof.requestKey,rootVersion:proof.rootVersion,factsDigest:proof.factsDigest,
   evidenceDigest:proof.evidenceDigest,operationDigest:proof.operationDigest,roleCodes:roles,permissionCodes:permissions,
   projectIds:projects,issuedAt:now,expiresAt:now+30};
 let signature:string;
 try{
   const codec=require(codecPath) as SignCodec;
   signature=await codec.issueXpCheckCapability(config.key,claims,proof.evidenceTuples,key=>storage.read(key),now);
 }catch{deny();}
 await tx.$executeRaw`SELECT xp_check_private.record_signed(${auth.companyId}::uuid,${auth.userId}::uuid,${auth.sessionId}::uuid,
   ${proof.checkId}::uuid,${proof.revisionId}::uuid,${roles}::text[],${permissions}::text[],${projects}::uuid[],
   ${config.keyId}::uuid,${BigInt(now)}::bigint,${BigInt(now+30)}::bigint,${signature}::text)`;
}

// Whole transaction starts with a Company fence and independently resolves
// opaque session/CSRF credentials. The same context reads and verifies the
// locked canonical facts and bytes, transitions root and children, records
// the signed origin, bindings, events and audit, or rolls back all effects.
export async function executeXpSignedRootCheck(
 prisma:PrismaService, access:ProjectAccessService, storage:Pick<DocumentStorage,'read'>,
 config:XpCheckWorkerConfig, credentials:Parameters<typeof withXpCheckCredentials>[1],
 childId:string, command:XpRootCheckCommand,
):Promise<void>{
 if(typeof childId!=='string'||!UUID.test(childId)||!UUID.test(config.targetId)||!UUID.test(config.keyId)||
   !/^[a-z_][a-z0-9_]{0,62}$/.test(config.writerRole)||!Buffer.isBuffer(config.key)||config.key.length!==32)deny();
 const pinned={targetId:config.targetId,keyId:config.keyId,writerRole:config.writerRole,key:Buffer.from(config.key)};
 const input={requestKey:command.requestKey,expectedRootVersion:command.expectedRootVersion,reason:command.reason};
 try{
  await withXpCheckCredentials(prisma,credentials,async context=>{
   await assertWriter(context,pinned.writerRole);
   await recordXpSignedRootCheck(context,access,storage,childId,input,(same,proof)=>{
     if(same!==context)deny();
     return signedOrigin(context,proof,pinned,storage);
   });
  });
 }finally{pinned.key.fill(0);}
}
