// Only the inactive versioned checkout's ignored API build outputs are disposable.
// The operator must separately keep the service stopped and checkout quiescent.
import {execFileSync} from 'node:child_process';
import {lstatSync,realpathSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {dirname,basename,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const [action,commit,mode,...extra]=process.argv.slice(2);
const oid=/^[0-9a-f]{40}$/;
const need=(ok,message)=>{if(!ok)throw Error(message);};
const stat=p=>{try{return lstatSync(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',timeout:5000,maxBuffer:1048576}).trim();
need(['check','clean'].includes(action)&&oid.test(commit??'')&&['fresh','upgrade'].includes(mode)&&!extra.length,'Expected action, approved commit and deployment mode.');
const releases=dirname(root),active=join(dirname(releases),'current');
need(realpathSync(root)===root&&basename(root)===commit&&basename(releases)==='releases','Preparation requires a real versioned releases/<commit> checkout.');
need(git('rev-parse','--show-toplevel')===root&&git('rev-parse','HEAD')===commit&&!git('status','--porcelain'),'Preparation requires a clean approved checkout.');
const activeStat=stat(active);
if(activeStat){
 need(activeStat.isSymbolicLink(),'Current release pointer must be a symlink.');
 const target=realpathSync(active);
 need(target!==root&&dirname(target)===releases&&oid.test(basename(target))&&lstatSync(target).isDirectory(),'Refusing preparation of active or ambiguous release.');
}else need(mode==='fresh','Upgrade requires an independently identified current release pointer.');
const api=join(root,'apps/api');
for(const p of [join(root,'apps'),api])need(lstatSync(p).isDirectory()&&realpathSync(p)===p,'API build parent must be a real directory.');
const paths=['apps/api/dist','apps/api/tsconfig.build.tsbuildinfo','apps/api/tsconfig.tsbuildinfo'];
need(!git('ls-files','--',...paths),'Refusing to remove tracked files.');
for(const [i,p] of paths.entries())git('check-ignore','--',i===0?p+'/':p);
const targets=paths.map(p=>join(root,p));
const within=(p,parent)=>p===parent||p.startsWith(parent+'/');
// Linux mountinfo also detects same-device bind mounts (st_dev alone does not).
if(process.platform==='linux'){
 const mountpoints=readFileSync('/proc/self/mountinfo','utf8').trim().split('\n').map(l=>l.split(' ')[4].replace(/\\(040|011|012|134)/g,(_,n)=>({'040':' ','011':'\t','012':'\n','134':'\\'})[n]));
 need(!mountpoints.some(p=>(p!==root&&within(p,root)&&within(api,p))||targets.some(t=>within(p,t))),'Refusing to remove mounted API build paths.');
}
const device=lstatSync(api).dev;let count=0;
function inspect(p,s,dirAllowed){
 need(++count<=100000&&s.dev===device&&!s.isSymbolicLink(),'Unsafe or oversized API build output.');
 if(s.isDirectory()&&dirAllowed){for(const name of readdirSync(p)){const q=join(p,name);inspect(q,lstatSync(q),true);}return;}
 need(s.isFile()&&s.nlink===1,'API build output must be ordinary private files.');
}
for(const [i,p] of targets.entries()){
 const s=stat(p);if(!s)continue;
 need(i===0?s.isDirectory():s.isFile(),'Unexpected API build output type.');inspect(p,s,i===0);
}
if(action==='clean')for(const p of targets)rmSync(p,{recursive:true,force:true});
console.log(action==='clean'?'Inactive API build outputs cleared.':'Inactive API build preflight passed.');
