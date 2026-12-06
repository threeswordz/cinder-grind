// Owned source/restore readback. Caller must supply clients for the freshly
// created synthetic cluster only. No SQL mutation or production adapter.
import {fingerprintSyntheticPgInventory,quoteInventoryIdentifier} from './synthetic-pg-inventory.mjs';
import {pinSyntheticPgSequences} from './synthetic-pg-structure.mjs';
const need=v=>{if(!v)throw Error('SYNTHETIC_PG_READBACK_HOLD');};
export function validateSyntheticPgPair(sourceUrl,restoreUrl,identity){
 need(typeof identity==='string'&&/^[a-f0-9]{32}$/u.test(identity));
 const parse=(raw,kind)=>{const u=new URL(raw);need(u.protocol==='postgresql:'&&u.hostname==='127.0.0.1'&&u.port&&u.username==='postgres'&&/^[a-f0-9]{48}$/u.test(u.password)&&u.pathname===`/data_${kind}_${identity}`&&u.search==='?schema=public'&&!u.hash);return u;};
 const source=parse(sourceUrl,'intake'),restore=parse(restoreUrl,'restore');need(source.port===restore.port&&source.password===restore.password);
 return {port:source.port,sourceDatabase:source.pathname.slice(1),restoreDatabase:restore.pathname.slice(1)};
}
export async function readSyntheticPgProof(db,identity,kind){
 need(typeof identity==='string'&&/^[a-f0-9]{32}$/u.test(identity)&&['intake','restore'].includes(kind));
 const rows=await db.$queryRaw`SELECT current_database() AS db, host(inet_server_addr()) AS address, current_setting('server_version_num') AS version, current_setting('data_intake_fixture.identity', true) AS identity, (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid, (pg_control_system()).system_identifier::text AS cluster`;
 need(rows.length===1);const p=rows[0];need(p.db===`data_${kind}_${identity}`&&p.address==='127.0.0.1'&&p.version==='170011'&&p.identity===identity&&/^[0-9]+$/u.test(p.oid)&&/^[0-9]+$/u.test(p.cluster));return p;
}
export function assertDistinctSyntheticPgPair(source,restore){need(source.cluster===restore.cluster&&source.oid!==restore.oid&&source.db!==restore.db);}
export async function readSyntheticPgInventory(db,identity,kind){
 return db.$transaction(async tx=>{
  await tx.$executeRaw`SET TRANSACTION READ ONLY`;
  await readSyntheticPgProof(tx,identity,kind);
  await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
  await tx.$executeRaw`SET LOCAL DateStyle TO 'ISO, YMD'`;
  await tx.$executeRaw`SET LOCAL bytea_output TO 'hex'`;
  await tx.$executeRaw`SET LOCAL extra_float_digits TO 3`;
  await tx.$executeRaw`SET LOCAL search_path TO pg_catalog`;
  const relations=await tx.$queryRaw`SELECT n.nspname::text AS schema,c.relname::text AS table FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p') AND left(n.nspname,3) <> 'pg_' AND n.nspname <> 'information_schema' ORDER BY n.nspname,c.relname LIMIT 513`;
  need(relations.length>0&&relations.length<=512);const tables=[];let bytes=0;
  for(const rel of relations){
   const name=quoteInventoryIdentifier(rel.schema)+'.'+quoteInventoryIdentifier(rel.table);
   const columns=await tx.$queryRaw`SELECT jsonb_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid))::text AS value FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE n.nspname=${rel.schema} AND c.relname=${rel.table} AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum LIMIT 257`;
   // Refuse to even read private CHECK key data, including in a disposable DB.
   if(rel.schema==='xp_check_private'&&rel.table==='signing_keys'){
    const keyCount=await tx.$queryRaw`SELECT count(*)::text AS count FROM xp_check_private.signing_keys`;need(keyCount.length===1&&keyCount[0].count==='0');
   }
   const rows=await tx.$queryRawUnsafe(`SELECT to_jsonb(t)::text AS value FROM ONLY ${name} t LIMIT 5001`);
   need(columns.length>0&&columns.length<=256&&rows.length<=5000);
   for(const r of [...columns,...rows]){need(typeof r.value==='string');bytes+=Buffer.byteLength(r.value);need(bytes<=32*1024*1024);}
   tables.push({...rel,columns:columns.map(x=>x.value),rows:rows.map(x=>x.value)});
  }
  const result=fingerprintSyntheticPgInventory(tables);need(result.status==='SYNTHETIC_PG_INVENTORY_PINNED');return result;
 },{isolationLevel:'RepeatableRead',timeout:120000});
}

// Sequence state is non-MVCC; caller owns a quiescent disposable fixture.
export async function readSyntheticPgSequences(db,identity,kind){
 return db.$transaction(async tx=>{
  await tx.$executeRaw`SET TRANSACTION READ ONLY`;
  await readSyntheticPgProof(tx,identity,kind);
  const names=await tx.$queryRaw`SELECT n.nspname::text AS schema,c.relname::text AS sequence FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='S' AND left(n.nspname,3)<>'pg_' AND n.nspname<>'information_schema' ORDER BY n.nspname,c.relname LIMIT 513`;
  need(names.length<=512);const rows=[];
  for(const rel of names){const name=quoteInventoryIdentifier(rel.schema)+'.'+quoteInventoryIdentifier(rel.sequence);const state=await tx.$queryRawUnsafe(`SELECT last_value::text AS "lastValue",is_called AS "isCalled" FROM ${name}`);need(state.length===1);rows.push({...rel,...state[0]});}
  const result=pinSyntheticPgSequences(rows);need(result.status==='SYNTHETIC_PG_SEQUENCES_PINNED');return result;
 },{isolationLevel:'RepeatableRead',timeout:120000});
}
