import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {createHrRevealRequest as gate,assertHrRevealVersion as version} from './hr-reveal-request.ts';
test('new protected reveal aborts predecessor and old completion cannot finish the new request',()=>{const g=gate(),a=g.begin(),b=g.begin();assert.equal(a.aborted,true);assert.equal(g.accepts(a),false);g.finish(a);assert.equal(g.accepts(b),true);g.finish(b);assert.equal(g.accepts(b),false);});
test('hide/revalidation/teardown aborts active request even if late response is delivered',()=>{const g=gate(),a=g.begin();g.invalidate();g.invalidate();assert.equal(a.aborted,true);assert.equal(g.accepts(a),false);const b=g.begin();assert.equal(g.accepts(b),true);assert.equal(g.accepts(a),false);});
test('actual delayed HTTP reveal closes server connection when editor invalidates',async()=>{
 let started,closed;const ready=new Promise(r=>started=r),done=new Promise(r=>closed=r);
 const server=createServer((req,res)=>{res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'private, no-store'});res.write('{"data":');started();res.once('close',()=>closed(res.writableFinished));});
 await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});
 try{const g=gate(),signal=g.begin(),pending=fetch('http://127.0.0.1:'+server.address().port,{signal}).then(r=>r.json());await ready;g.invalidate();await assert.rejects(pending);assert.equal(await done,false);assert.equal(g.accepts(signal),false);}
 finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
test('exact requested revision is required; mismatches cannot be displayed as another version',()=>{assert.doesNotThrow(()=>version(2,2));for(const [a,b] of [[0,0],[1,2],[2,1],[1.5,1.5]])assert.throws(()=>version(a,b),/HR_REVEAL_VERSION_MISMATCH/);});
