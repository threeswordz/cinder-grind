import {realpathSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline';

// pg_restore --list emits stable unquoted identifiers for these fixed ASCII
// schema/table names. A TABLE DATA entry is forbidden regardless of row count.
// Accept historical archives without the schema; their manifests and restore
// migration status still have separate verification gates.
export async function assertKeylessArchiveListing(lines){
 let archiveHeader=false,objects=0,forbidden=false;
 for await(const raw of lines){
  if(typeof raw!=='string')throw Error('XP_CHECK_ARCHIVE_HOLD');
  const line=raw.trim();
  if(/^;\s*Archive created at\b/.test(line))archiveHeader=true;
  if(/^\d+;\s+\d+\s+\d+\s+/.test(line)){
   objects++;
   if(/^\d+;\s+\d+\s+\d+\s+TABLE DATA\s+xp_check_private\s+signing_keys(?:\s|$)/.test(line))forbidden=true;
  }
 }
 if(!archiveHeader||objects===0||forbidden)throw Error('XP_CHECK_ARCHIVE_HOLD');
}
// import.meta.url is symlink-resolved, so resolve argv too. A literal match
// silently skipped the whole check, and exit 0, through a symlinked checkout.
if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
 try{await assertKeylessArchiveListing(createInterface({input:process.stdin,crlfDelay:Infinity}));}
 catch{console.error('XP_CHECK_ARCHIVE_HOLD');process.exitCode=1;}
}
