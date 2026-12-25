// Real disposable Chromium checks HR Round 4 registration controls against synthetic transport.
// Synthetic transport only; no retained Company, database, API or credentials.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../apps/web/', import.meta.url));
const require = createRequire(path.join(root, 'package.json'));
const { createServer, transformWithOxc } = await import(pathToFileURL(require.resolve('vite')).href);
const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', 'google-chrome', 'chromium', 'chromium-browser'].find(bin =>
  spawnSync(bin, ['--version'], { stdio: 'ignore' }).status === 0);
assert.ok(chrome, 'Actual Chromium required for HR Round 4 registration UI proof; never substitute SSR');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'erp-hr-round4-registration-browser-'));
const harness = await readFile(new URL('./hr-round4-registration-browser-fixture.tsx', import.meta.url), 'utf8');
const vite = await createServer({
  root, configFile: false,
  // Prebundle up front: a late dependency discovery reloads the page mid-journey.
  optimizeDeps: { include: ['react','react-dom','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','@tanstack/react-query','zod','@mui/material','@emotion/react','@emotion/styled'] },
  server: { host: '127.0.0.1', port: 0, hmr: false },
  plugins: [{
    name: 'hr-round4-registration-browser-fixture',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/__hr-round4-registration') return next();
        res.setHeader('Content-Type', 'text/html');
        res.end('<!doctype html><html><body><div id="root"></div><script type="module" src="/__hr-round4-registration.tsx"></script></body></html>');
      });
    },
    resolveId(id) { if (id === '/__hr-round4-registration.tsx') return '\0hr-round4-registration.tsx'; },
    async load(id) {
      if (id === '\0hr-round4-registration.tsx') return transformWithOxc(harness,
        path.join(root, '__hr-round4-registration.tsx'), { lang: 'tsx', jsx: { runtime: 'automatic' } });
    },
  }],
});
try {
  await vite.listen();
  const address = vite.httpServer.address();
  const url = 'http://127.0.0.1:' + address.port + '/__hr-round4-registration';
  // Real wall-clock scheduling: no --dump-dom or virtual-time budget.
  // CDP supplies trusted pointer input. All journey
  // assertions still execute in the existing React/MUI fixture.
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const child = spawn(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--no-proxy-server', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + temporary,
    '--window-size=1280,1000', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let err='', launchError, exited=false, socket;
  child.stderr.on('data', chunk => err=(err+chunk).slice(-6000));
  child.on('error', error => { launchError=error; });
  const closed = new Promise(resolve => child.once('close', () => { exited=true; resolve(); }));
  try {
    const deadline=Date.now()+150000;
    let port;
    while(Date.now()<deadline&&!port){
      if(launchError)throw launchError;
      if(exited)throw Error('Chromium exited before DevTools ready: '+err);
      try{port=(await readFile(path.join(temporary,'DevToolsActivePort'),'utf8')).split('\n')[0];}
      catch{await pause(50);}
    }
    assert.ok(port,'Chromium DevTools port missing');
    const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(5000)})).json();
    const target=targets.find(t=>t.type==='page');
    assert.ok(target?.webSocketDebuggerUrl,'Chromium page target missing');
    socket=new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Chromium DevTools connection timeout')),5000);
      socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
      socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('Chromium DevTools connection failed'));},{once:true});
    });
    let seq=0;const pending=new Map();
    socket.addEventListener('message',event=>{
      const m=JSON.parse(event.data);
      if(m.method==='Runtime.consoleAPICalled'){
        const line=m.params.args.map(arg=>arg.value??arg.description??'').join(' ');
        if(line.startsWith('HR_R4_JOURNEY'))console.log(line);
      }
      if(!m.id)return;
      const p=pending.get(m.id);if(!p)return;
      pending.delete(m.id);clearTimeout(p.timer);
      m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);
    });
    socket.addEventListener('close',()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Chromium DevTools closed'));}pending.clear();});
    const cdp=(method,params={})=>new Promise((resolve,reject)=>{
      const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},5000);
      pending.set(id,{resolve,reject,timer});
      try{socket.send(JSON.stringify({id,method,params}));}catch(e){clearTimeout(timer);pending.delete(id);reject(e);}
    });
    const evaluate=async expression=>{
      const response=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      assert.ok(!response.exceptionDetails,JSON.stringify(response.exceptionDetails));
      return response.result.value;
    };
    await cdp('Runtime.enable');
    await cdp('Page.enable');
    await cdp('Emulation.setFocusEmulationEnabled',{enabled:true});
    const navigation=await cdp('Page.navigate',{url});
    assert.ok(!navigation.errorText,navigation.errorText);
    let lastInput=0,done=false;
    while(Date.now()<deadline){
      if(exited)throw Error('Chromium exited: '+err);
      const state=await evaluate("({result:document.body?.dataset.result??null,error:document.body?.dataset.error??null,input:window.__hrR4Input&&!window.__hrR4Input.done?window.__hrR4Input.id:null})");
      if(state.result==='FAIL')throw Error(state.error??'Fixture failed');
      if(state.result==='PASS'){done=true;break;}
      if(state.input===null){lastInput=0;}
      if(state.input!==null&&state.input!==lastInput){
        const id=state.input;lastInput=id;let error=null;
        try{
          // MUI's closing portal/backdrop can temporarily cover an otherwise
          // enabled full-width button. Wait for the same live target to be
          // hit-testable on consecutive observations; never click through it.
          let point,previous=null,stable=false;
          const pointerDeadline=Math.min(deadline,Date.now()+4000);
          while(Date.now()<pointerDeadline){
            point=await evaluate(`(()=>{const r=window.__hrR4Input,el=r?.node;if(r?.id!==${id}||!el?.isConnected)return {detached:true,requestId:r?.id??null,stage:r?.stage??null,target:r?.target??null};el.scrollIntoView({block:'center',inline:'center'});const b=el.getBoundingClientRect(),x=b.x+b.width/2,y=b.y+b.height/2,top=document.elementFromPoint(x,y);return {x,y,stage:r.stage,targetLabel:r.target,hit:!!top&&el.contains(top),disabled:!!el.disabled||el.getAttribute('aria-disabled')==='true'||!!el.closest('.Mui-disabled'),width:b.width,height:b.height,target:(el.textContent??'').trim().slice(0,80),occluder:top?{tag:top.tagName,role:top.getAttribute('role'),className:String(top.className).slice(0,160)}:null};})()`);
            if(point?.detached)throw Error('Trusted target detached: '+JSON.stringify(point));
            if(point?.hit&&!point.disabled&&point.width>0&&point.height>0){
              if(previous&&Math.abs(previous.x-point.x)<1&&Math.abs(previous.y-point.y)<1){stable=true;break;}
              previous=point;
            }else previous=null;
            await pause(50);
          }
          assert.ok(stable&&point&&previous&&point.hit&&!point.disabled&&point.width>0&&point.height>0&&Math.abs(previous.x-point.x)<1&&Math.abs(previous.y-point.y)<1,'Trusted target not visible/enabled/hit-testable: '+JSON.stringify(point));
          const {x,y}=point;
          await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
          await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
          await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1});
          const field=await evaluate(`(()=>{const r=window.__hrR4Input;return r?.id===${id}&&typeof r.value==='string'?{value:r.value,focused:document.activeElement===r.node}:null;})()`);
          if(field){
            assert.ok(field.focused,'Text input must be focused by trusted pointer');
            await cdp('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:process.platform==='darwin'?4:2,commands:['SelectAll']});
            await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:process.platform==='darwin'?4:2});
            await cdp('Input.insertText',{text:field.value});
            assert.ok(await evaluate(`(()=>{const r=window.__hrR4Input;return r?.id===${id}&&r.node.value===r.value&&document.activeElement===r.node&&r.trusted===true;})()`),'Trusted text input not applied');
          }
        }catch(e){error=String(e);}
        await evaluate(`(()=>{const r=window.__hrR4Input;if(r?.id!==${id})throw Error('Input request replaced');r.error=${JSON.stringify(error)};r.done=true;return true;})()`);
      }
      await pause(30);
    }
    assert.ok(done,'HR Round 4 registration browser timed out: '+err);
  } finally {
    socket?.close();
    if(!exited){child.kill('SIGKILL');await closed;}
  }
  console.log('HR_R4_REGISTRATION_BROWSER_PASS: actual HR registration component and HR workspace, synthetic transport; date fixture event setup; no native HTTP/database or human acceptance claim');
} finally {
  await vite.close();
  await rm(temporary, { recursive: true, force: true });
}
