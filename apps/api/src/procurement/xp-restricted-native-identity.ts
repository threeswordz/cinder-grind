// Test-only identity proof for the owned restricted procurement delta. This
// never authorizes runtime, relaxes a hold, or provisions database grants.
type Tx={$queryRaw<T>(sql:TemplateStringsArray,...values:unknown[]):PromiseLike<T>};
type Row=Readonly<{name:string;identity:string|null;version:string;address:string;port:number;databaseOid:string;serverStarted:string;login:string;effectiveRole:string;primary:boolean}>;
type Role='postgres'|'xp_fixture_runtime';
const hold=():never=>{throw Error('XP_RESTRICTED_NATIVE_IDENTITY_HOLD');};
export async function proveXpRestrictedNativeIdentity(tx:Tx,identity:string,port:number,role:Role,owner?:Row){
 if(!/^[0-9a-f]{32}$/.test(identity)||!Number.isInteger(port)||port<1||port>65535||!['postgres','xp_fixture_runtime'].includes(role)||
  (role==='postgres'?owner!==undefined:owner===undefined))hold();
 const rows=await tx.$queryRaw<Row[]>`
  SELECT current_database() AS name,current_setting('xp_fixture.identity',true) AS identity,
   current_setting('server_version_num') AS version,pg_catalog.host(pg_catalog.inet_server_addr()) AS address,
   pg_catalog.inet_server_port() AS port,d.oid::text AS "databaseOid",EXTRACT(EPOCH FROM pg_catalog.pg_postmaster_start_time())::text AS "serverStarted",
   session_user::text AS login,current_user::text AS "effectiveRole",NOT pg_catalog.pg_is_in_recovery() AS "primary"
  FROM pg_catalog.pg_database d WHERE d.datname=current_database()`;
 const row=rows[0];
 if(rows.length!==1||!row||row.name!=='receiving_'+identity||row.identity!==identity||row.version!=='170011'||row.address!=='127.0.0.1'||row.port!==port||
  !/^[1-9][0-9]*$/.test(row.databaseOid)||typeof row.serverStarted!=='string'||!row.serverStarted||row.login!==role||row.effectiveRole!==role||row.primary!==true)return hold();
 if(owner&&(owner.login!=='postgres'||owner.effectiveRole!=='postgres'||owner.name!==row.name||owner.identity!==row.identity||owner.version!==row.version||
  owner.address!==row.address||owner.port!==row.port||owner.databaseOid!==row.databaseOid||owner.serverStarted!==row.serverStarted||owner.primary!==true))hold();
 return Object.freeze({...row});
}
