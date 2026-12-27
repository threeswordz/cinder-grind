// Exact site change permission layer (PM13, #557): one forward migration that defines two
// permissions and grants neither. No table, column, row or role grant changes. Source and
// historical proof only; it authorizes no Production use.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
export const siteChangeMigrationPins=Object.freeze({
 '20261227040000_site_change_permissions':'e813971eae1e73a031d60125f2bc6844a4875051',
});
export const siteChangeCatalog=Object.freeze([
 ['prepare','Submit, correct and withdraw material and work-method change requests within effective Project scope'],
 ['review','Approve or return material and work-method change requests waiting for the reviewer\'s own role'],
].map(([action,description],i)=>Object.freeze({id:'d1557000-0000-4000-8000-'+String(i+1).padStart(12,'0'),permission_code:'projects.site_change.'+action,module_code:'PROJECTS',description})));
const names=Object.keys(siteChangeMigrationPins);
const pathOf=name=>'apps/api/prisma/migrations/'+name+'/migration.sql';
const blob=input=>{const bytes=Buffer.from(input);return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');};

export function verifySiteChangeMigrationSource(migrationNames,read=readFileSync){
 const present=migrationNames.filter(name=>Object.hasOwn(siteChangeMigrationPins,name));
 if(!present.length)return false;
 assert.deepEqual([...present].sort(),names,'Partial or duplicate Site change migration group');
 for(const name of names)assert.equal(blob(read(pathOf(name))),siteChangeMigrationPins[name],'Changed Site change migration '+name);
 return true;
}
// The exact new ledger rows a forward upgrade to this source must add; empty without the layer.
export function siteChangeUpgradeLayer(migrationNames=readdirSync('apps/api/prisma/migrations'),read=readFileSync){
 return verifySiteChangeMigrationSource(migrationNames,read)?names.map(name=>({name,checksum:createHash('sha256').update(read(pathOf(name))).digest('hex')})):[];
}
// Accepts `git diff --name-status` rows; returns the exact rows this layer explains.
export function admittedSiteChangeMigrations(changes){
 const migrationNames=changes.map(row=>row.split('\t')[1]?.split('/').at(-2)).filter(Boolean);
 return verifySiteChangeMigrationSource(migrationNames)?names.map(name=>'A\t'+pathOf(name)):[];
}
export const requiresSiteChangeLayer=delta=>names.some(name=>delta.includes(pathOf(name)));

/** Both definitions, granted to nobody, after an approved upgrade; neither before it or after a rollback. */
export async function verifySiteChangeHistoricalIncrement(db,before,approved){
 const expected=approved&&before!==undefined;
 assert.ok(!before?.migrations?.some(row=>names.includes(row.migration_name)),'Already-installed Site change predecessor needs a dedicated upgrade contract');
 const rows=await db.$queryRawUnsafe('SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS "rolledBack" FROM public._prisma_migrations WHERE migration_name=ANY($1::text[]) ORDER BY migration_name',names);
 const catalog=await db.$queryRawUnsafe("SELECT id::text AS id,permission_code,module_code,description FROM permissions WHERE permission_code LIKE 'projects.site\\_change.%' OR id=ANY($1::uuid[]) ORDER BY id",siteChangeCatalog.map(row=>row.id));
 if(!expected){
  assert.deepEqual({rows,catalog},{rows:[],catalog:[]},'Site change layer present outside an approved upgrade');
  return {present:false,ids:[]};
 }
 assert.deepEqual(rows,siteChangeUpgradeLayer(names).map(({name,checksum})=>({migration_name:name,checksum,finished:true,rolledBack:false})),'Exact Site change migration history required');
 assert.deepEqual(catalog,siteChangeCatalog.map(row=>({...row})),'Site change permission definitions drifted');
 const grants=await db.$queryRawUnsafe('SELECT count(*)::text AS count FROM role_permissions WHERE permission_id=ANY($1::uuid[])',siteChangeCatalog.map(row=>row.id));
 assert.deepEqual(grants,[{count:'0'}],'New Site change definitions must not grant permissions');
 return {present:true,ids:siteChangeCatalog.map(row=>row.id)};
}

export function assertSiteChangeRehearsalEvidence(evidence,expectedTree,requiresLayer){
 const selected=(evidence.migrationNames??[]).filter(name=>Object.hasOwn(siteChangeMigrationPins,name));
 assert.deepEqual([...selected].sort(),requiresLayer?names:[],'Unexpected or incomplete Site change rehearsal migration');
 if(!requiresLayer){assert.equal(evidence.siteChange,undefined,'Unexpected Site change receipt');return;}
 assert.match(expectedTree,/^[a-f0-9]{40}$/);
 assert.deepEqual(evidence.siteChange,{releaseTree:expectedTree,historicalPreservation:'PASS',rollbackAbsence:'PASS'},'Exact Site change historical/rollback receipt required');
}
