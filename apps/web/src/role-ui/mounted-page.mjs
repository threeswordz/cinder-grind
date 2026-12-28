// Mounts real components in headless Chrome for tests that need effects, layout
// or print styles. Synthetic data only: every request the page makes is stubbed.
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createServer,transformWithOxc} from 'vite';

const browsers=['google-chrome','chromium','chromium-browser','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];

/** Runs `use` with one browser; `load` opens a fresh page of the TSX `fixture`. Always removes its own browser, server and files. */
export async function withMountedPage(fixture,use){
  const chrome=browsers.find(bin=>spawnSync(bin,['--version'],{stdio:'ignore'}).status===0);
  if(!chrome)throw Error('Chrome or Chromium is required for this test');
  const directory=await mkdtemp(path.join(tmpdir(),'erp-mounted-page-')),errors=[],pending=new Map();
  let vite,browser,socket,sequence=0,stderr='';
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error('No reply to '+method));},15_000);
    pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));
  });
  const evaluate=async expression=>{
    const reply=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(reply.exceptionDetails)throw Error(reply.exceptionDetails.exception?.description??reply.exceptionDetails.text);
    return reply.result.value;
  };
  const until=async(expression,label=expression)=>{
    for(const end=Date.now()+15_000;Date.now()<end;await sleep(40)){const value=await evaluate(expression);if(value)return value;}
    throw Error('Timed out: '+label+'\n'+errors.join('\n')+'\n'+await evaluate('document.body.innerText'));
  };
  try{
    vite=await createServer({root:process.cwd(),configFile:false,logLevel:'silent',appType:'custom',cacheDir:path.join(directory,'vite'),
      optimizeDeps:{include:['react','react-dom','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','@mui/material','@tanstack/react-query']},
      server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{name:'mounted-page',
        configureServer(server){server.middlewares.use('/__page',(_,response)=>{response.setHeader('Content-Type','text/html');
          response.end('<!doctype html><html><body><div id="root"></div><script type="module" src="/__mounted.tsx"></script></body></html>');});},
        resolveId:id=>id==='/__mounted.tsx'?'\0mounted.tsx':undefined,
        load:id=>id==='\0mounted.tsx'?transformWithOxc(fixture,path.join(process.cwd(),'__mounted.tsx'),{lang:'tsx',jsx:{runtime:'automatic'}}):undefined}]});
    await vite.listen();
    browser=spawn(chrome,['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--no-proxy-server','--no-first-run',
      '--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+path.join(directory,'profile'),'about:blank'],{stdio:['ignore','ignore','pipe']});
    browser.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-2000);});
    let port;
    for(const end=Date.now()+20_000;!port&&Date.now()<end;await sleep(50)){
      if(browser.exitCode!==null)throw Error('Chrome stopped: '+stderr);
      port=Number((await readFile(path.join(directory,'profile/DevToolsActivePort'),'utf8').catch(()=>'')).split('\n')[0]);
    }
    if(!port)throw Error('Chrome did not start: '+stderr);
    const page=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(target=>target.type==='page');
    socket=new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
    socket.addEventListener('message',event=>{
      const message=JSON.parse(event.data),wait=pending.get(message.id);
      if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.exception?.description??message.params.exceptionDetails.text);
      if(!wait)return;
      pending.delete(message.id);clearTimeout(wait.timer);
      if(message.error)wait.reject(Error(message.error.message));else wait.resolve(message.result);
    });
    await send('Page.enable');await send('Runtime.enable');
    let loads=0;
    const load=async()=>{
      await send('Page.navigate',{url:'http://127.0.0.1:'+vite.httpServer.address().port+'/__page?'+ ++loads});
      await until('location.search==='+JSON.stringify('?'+loads)+'&&Boolean(window.mounted)','the page did not mount');
    };
    return await use({load,evaluate,until,send,errors});
  }finally{
    for(const wait of pending.values())clearTimeout(wait.timer);
    socket?.close();
    if(browser&&browser.exitCode===null){const closed=new Promise(resolve=>browser.once('close',resolve));browser.kill();await Promise.race([closed,sleep(5_000)]);if(browser.exitCode===null)browser.kill('SIGKILL');}
    await vite?.close();
    await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
