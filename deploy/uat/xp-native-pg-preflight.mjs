import {accessSync,constants,realpathSync,statSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';
const required=['postgres','initdb','pg_isready','createdb','psql'];
const hold=()=>{throw Error('XP_PG17_NATIVE_PREREQUISITES_HOLD');};
const run=(file,args)=>execFileSync(file,args,{encoding:'utf8',timeout:5000,maxBuffer:4096,stdio:['ignore','pipe','ignore']});
// Preflight only: no database creation, startup, credential read, activation
// or claim of systemd/independent signer identity. Native initdb is non-root.
export function resolveXpNativePgBin({requested,uid,command=run}){
 if(!Number.isSafeInteger(uid)||uid<=0)hold();
 const raw=requested??command('pg_config',['--bindir']).trim();
 if(typeof raw!=='string'||!isAbsolute(raw)||/[\r\n\0]/.test(raw))hold();
 const dir=realpathSync(raw);if(!statSync(dir).isDirectory())hold();
 for(const name of required){
  const file=join(dir,name);if(!statSync(file).isFile())hold();accessSync(file,constants.X_OK);
  const version=command(file,['--version']).trim();
  if(!new RegExp('^'+name+' \\(PostgreSQL\\) 17\\.11(?: \\([^\\r\\n]*\\))?$').test(version))hold();
 }
 return dir;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{console.log(resolveXpNativePgBin({requested:process.env.XP_PG_BIN||undefined,uid:process.getuid?.()}));}
 catch{console.error('XP_PG17_NATIVE_PREREQUISITES_HOLD: native non-root host and all PostgreSQL 17.11 binaries required');process.exitCode=2;}
}
