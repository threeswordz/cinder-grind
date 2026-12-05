import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const service='construction-erp-xp-check@admission-preflight.service';
const socket='construction-erp-xp-check.socket';
const workerUser='construction-erp-check',apiGroup='construction-erp-api';
const safeName=/^[a-z_][a-z0-9_-]{0,62}$/;
const unitName=/^[A-Za-z0-9][A-Za-z0-9_.@-]*\.service$/;
const workerProps=['LoadState','User','Group','DynamicUser','SupplementaryGroups','NoNewPrivileges','ProtectSystem','ProtectHome','PrivateTmp','StandardInput','StandardOutput','LimitCORE'];
const socketProps=['LoadState','SocketUser','SocketGroup','SocketMode','Accept','MaxConnections','RemoveOnStop','Listen'];
const apiProps=['LoadState','User','Group','DynamicUser','SupplementaryGroups'];
const hold=()=>({status:'HOLD',systemdActivation:false,runtimeAdmission:false});
function props(text,names){
 const result=new Map();
 for(const line of text.trimEnd().split('\n')){const i=line.indexOf('=');if(i<1)throw Error('HOLD');const k=line.slice(0,i);if(!names.includes(k)||result.has(k))throw Error('HOLD');result.set(k,line.slice(i+1));}
 if(result.size!==names.length)throw Error('HOLD');return Object.fromEntries(result);
}
function numeric(text){if(!/^[0-9]+$/.test(text))throw Error('HOLD');const n=Number(text);if(!Number.isSafeInteger(n)||n<=0)throw Error('HOLD');return n;}
function identity(run,user){const lines=run('id',['-u',user]).trim();const uid=numeric(lines);const gid=numeric(run('id',['-g',user]).trim());const groups=run('id',['-G',user]).trim().split(/\s+/).map(numeric);if(!groups.includes(gid)||new Set(groups).size!==groups.length)throw Error('HOLD');return {uid,gid,groups};}
function gid(run,name){const fields=run('getent',['group',name]).trim().split(':');if(fields.length!==4||fields[0]!==name)throw Error('HOLD');return numeric(fields[2]);}

// Read-only installed-host configuration proof. No systemctl start/reload,
// no credential contents, no service activation, no claim of database proof.
export function checkXpHostPrerequisites({pid1,apiUnit,run}){
 if(pid1!=='systemd'||typeof apiUnit!=='string'||!unitName.test(apiUnit)||apiUnit===service)return hold();
 try{
  const show=(unit,names)=>props(run('systemctl',['show','--no-pager',...names.map(n=>'--property='+n),unit]),names);
  const w=show(service,workerProps),s=show(socket,socketProps),a=show(apiUnit,apiProps);
  if(w.LoadState!=='loaded'||s.LoadState!=='loaded'||a.LoadState!=='loaded'||w.User!==workerUser||w.Group!==workerUser||
    !safeName.test(a.User)||a.User===workerUser||a.Group!==apiGroup||[w.DynamicUser,a.DynamicUser].some(v=>v!=='no')||
    w.SupplementaryGroups!==''||a.SupplementaryGroups!==''||w.NoNewPrivileges!=='yes'||w.ProtectSystem!=='strict'||
    w.ProtectHome!=='yes'||w.PrivateTmp!=='yes'||w.StandardInput!=='socket'||w.StandardOutput!=='socket'||w.LimitCORE!=='0'||
    s.SocketUser!=='root'||s.SocketGroup!==apiGroup||!['660','0660'].includes(s.SocketMode)||s.Accept!=='yes'||s.MaxConnections!=='8'||
    s.RemoveOnStop!=='yes'||s.Listen!=='/run/construction-erp-xp-check.sock (Stream)')return hold();
  const worker=identity(run,w.User),api=identity(run,a.User),workerGid=gid(run,workerUser),apiGid=gid(run,apiGroup);
  if(worker.uid===api.uid||workerGid===apiGid||worker.gid!==workerGid||api.gid!==apiGid||worker.groups.length!==1||
     api.groups.includes(workerGid)||worker.groups.includes(apiGid))return hold();
  return {status:'CONFIGURATION_PREREQUISITES_ONLY',systemdActivation:false,runtimeAdmission:false};
 }catch{return hold();}
}
function main(){
 let pid1='unsupported';
 try{if(process.platform==='linux')pid1=readFileSync('/proc/1/comm','utf8').trim();}catch{/* no host proof */}
 const result=checkXpHostPrerequisites({pid1,
  apiUnit:process.argv.length===3?process.argv[2]:'',run:(cmd,args)=>execFileSync(cmd,args,{encoding:'utf8',timeout:5000,maxBuffer:65536,stdio:['ignore','pipe','ignore'],env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LC_ALL:'C'}})});
 console.log(JSON.stringify(result));process.exitCode=result.status==='HOLD'?2:0;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main();
