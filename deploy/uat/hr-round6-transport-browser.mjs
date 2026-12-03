// New isolated HR transport proof. Real Chromium and loopback HTTP, no ERP app,
// database, credentials, existing browser suites, or production endpoints.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const source=process.argv[2]??fileURLToPath(new URL('../../apps/web/src/hr/hr-document-transport.ts',import.meta.url));
const temp=await mkdtemp(path.join(tmpdir(),'hr-r6-transport-'));
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const listen=server=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port));});
const close=async server=>{server.closeAllConnections();if(server.listening)await new Promise(r=>server.close(r));};
let child,socket,ui,api,exited=false;
try{
 const build=spawnSync('tsc',['--strict','--noUncheckedIndexedAccess','--exactOptionalPropertyTypes','--target','es2022','--module','es2022','--outDir',temp,source],{encoding:'utf8'});
 assert.equal(build.status,0,build.stderr||build.stdout||'TypeScript unavailable');
 const script=await readFile(path.join(temp,'hr-document-transport.js'));
 ui=createServer((req,res)=>{if(req.url==='/transport.js'){res.writeHead(200,{'Content-Type':'application/javascript'});res.end(script);}else{res.writeHead(200,{'Content-Type':'text/html'});res.end('<!doctype html><title>HR transport synthetic fixture</title>');}});
 const origin=await listen(ui);
 const body=Buffer.from([1,2,3,4,255]);let slowClosed=false;
 api=createServer((req,res)=>{
  const route=req.url;
  const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Credentials':'true','Access-Control-Expose-Headers':'Content-Disposition','Cache-Control':'private, no-store','Content-Type':'text/plain','Content-Disposition':"attachment; filename*=UTF-8''synthetic.txt"};
  if(route==='/hidden')delete headers['Access-Control-Expose-Headers'];
  if(route==='/cached')headers['Cache-Control']='public';
  if(route==='/oversize'){res.writeHead(200,{...headers,'Content-Length':String(8*1024*1024+1)});res.end();return;}
  if(route==='/slow'){res.writeHead(200,headers);res.write(body.subarray(0,2));const timer=setTimeout(()=>res.end(body.subarray(2)),4000);res.on('close',()=>{clearTimeout(timer);slowClosed=true;});return;}
  res.writeHead(200,{...headers,'Content-Length':body.length});res.end(body);
 });
 const endpoint=await listen(api);
 const chrome=['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium','chromium','google-chrome','chromium-browser'].find(bin=>spawnSync(bin,['--version'],{stdio:'ignore'}).status===0);
 assert.ok(chrome,'Actual Chromium required');
 child=spawn(chrome,['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--no-proxy-server','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+path.join(temp,'profile'),'about:blank'],{stdio:'ignore'});
 child.on('exit',()=>{exited=true;});let port;
 for(let i=0;i<200&&!port;i++){assert.equal(exited,false);try{port=(await readFile(path.join(temp,'profile','DevToolsActivePort'),'utf8')).split('\n')[0];}catch{await pause(50);}}
 assert.ok(port,'Chromium port missing');
 const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
 socket=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
 let seq=0;const pending=new Map();socket.addEventListener('message',ev=>{const m=JSON.parse(ev.data);if(!m.id)return;const call=pending.get(m.id);if(!call)return;pending.delete(m.id);clearTimeout(call.timer);m.error?call.reject(Error(JSON.stringify(m.error))):call.resolve(m.result);});
 const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP_TIMEOUT'));},12000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});
 await cdp('Page.enable');await cdp('Runtime.enable');const navigation=await cdp('Page.navigate',{url:origin});assert.ok(!navigation.errorText,'Chromium navigation held: '+navigation.errorText);
 let ready=false;for(let i=0;i<100&&!ready;i++){const value=await cdp('Runtime.evaluate',{expression:`location.origin===${JSON.stringify(origin)}&&document.readyState==='complete'`,returnByValue:true});ready=value.result.value===true;if(!ready)await pause(50);}
 assert.ok(ready,'Browser navigation not ready');
 const result=await cdp('Runtime.evaluate',{expression:`(async()=>{const {readProtectedDownload:read}=await import('/transport.js');const base=${JSON.stringify(endpoint)};const request=(route,signal)=>fetch(base+route,{credentials:'include',cache:'no-store',redirect:'error',signal});const fail=async route=>{try{await read(await request(route));return false;}catch(e){return e.message==='HR_DOWNLOAD_RESPONSE_INVALID';}};const valid=await read(await request('/valid'));const bytes=[...new Uint8Array(await valid.blob.arrayBuffer())];const hidden=await fail('/hidden'),cached=await fail('/cached'),oversize=await fail('/oversize');const abort=new AbortController();const response=await request('/slow',abort.signal);const operation=read(response,abort.signal);setTimeout(()=>abort.abort(),50);let cancelled=false;try{await operation;}catch{cancelled=true;}return {bytes,name:valid.fileName,hidden,cached,oversize,cancelled};})()`,awaitPromise:true,returnByValue:true});
 assert.ok(!result.exceptionDetails,JSON.stringify(result.exceptionDetails));
 assert.deepEqual(result.result.value,{bytes:[1,2,3,4,255],name:'synthetic.txt',hidden:true,cached:true,oversize:true,cancelled:true});
 for(let i=0;i<100&&!slowClosed;i++)await pause(20);
 assert.equal(slowClosed,true,'Server did not observe cancellation');
 console.log('HR_R6_TRANSPORT_CHROMIUM_PASS: actual cross-origin HTTP, exact bytes, required exposed header, cache/size rejection, abort and closed server stream; no ERP application UI claim');
}finally{
 socket?.close();if(child&&!exited){child.kill('SIGKILL');await new Promise(resolve=>{if(exited)resolve();else child.once('exit',resolve);});}
 if(api)await close(api);if(ui)await close(ui);await rm(temp,{recursive:true,force:true});
}
