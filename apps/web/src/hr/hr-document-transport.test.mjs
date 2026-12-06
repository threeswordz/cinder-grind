import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {prepareHrUpload as prepare,uploadFailure,assertUploadReceipt,assertDocumentTypePage as types,readProtectedDownload as read,HR_DOWNLOAD_MAX as max} from './hr-document-transport.ts';
const file={size:3,name:'synthetic.txt'},base={pending:null,file,documentTypeId:'type',requestId:'request',currentVersion:4,lastPage:true,activeTypeIds:['type'],authorized:true,revalidating:false,busy:false};
test('fresh upload binds exact file/type/version; pending replay survives page/type changes but not authority hold',()=>{
 const saved=prepare(base);assert.deepEqual(saved,{file,documentTypeId:'type',requestId:'request',expectedVersion:4});
 assert.equal(prepare({...base,pending:saved,file:{size:9},documentTypeId:'other',currentVersion:5,lastPage:false,activeTypeIds:[]}),saved);
 for(const patch of [{authorized:false},{revalidating:true},{busy:true}])assert.equal(prepare({...base,pending:saved,...patch}),null);
 for(const patch of [{file:{size:max+1}},{file:{size:0}},{lastPage:false},{activeTypeIds:[]},{currentVersion:-1}])assert.equal(prepare({...base,...patch}),null);
});
test('upload failure and receipt must distinguish uncertain commit from definite rejection',()=>{
 for(const code of [401,403,404])assert.equal(uploadFailure(code),'DENIED');for(const code of [400,409,413,415,422])assert.equal(uploadFailure(code),'REJECTED');for(const code of [undefined,429,500,503])assert.equal(uploadFailure(code),'UNCERTAIN');
 assert.doesNotThrow(()=>assertUploadReceipt(4,5));for(const version of [4,6,0])assert.throws(()=>assertUploadReceipt(4,version));
});
test('lookahead evidence type pagination accepts an exact final 100 and rejects false or repeated cursors',()=>{
 const rows=Array.from({length:100},(_,i)=>({id:String(i+1).padStart(3,'0')}));
 for(const nextCursor of [null,'100'])assert.equal(types({items:rows,nextCursor},'').items.length,100);
 assert.throws(()=>types({items:rows,nextCursor:'099'},''));assert.throws(()=>types({items:[rows[0],rows[0]],nextCursor:null},''));assert.throws(()=>types({items:[rows[0]],nextCursor:'001'},''));assert.throws(()=>types({items:rows,nextCursor:null},'001'));
});
const headers={'cache-control':'private, no-store','content-type':'text/plain','content-disposition':"attachment; filename*=UTF-8''synthetic.txt"};
test('real loopback HTTP stream returns exact bytes and attachment name',async()=>{
 const server=createServer((req,res)=>{res.writeHead(200,{...headers,'content-length':5});res.write(Buffer.from([1,2]));res.end(Buffer.from([3,4,5]));});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 try{const result=await read(await fetch('http://127.0.0.1:'+server.address().port));assert.equal(result.fileName,'synthetic.txt');assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),Buffer.from([1,2,3,4,5]));}
 finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
test('reject cached, malformed, nonattachment, oversize-declared and truncated responses',async()=>{
 for(const patch of [{'cache-control':'public'},{'content-disposition':'inline'},{'content-disposition':"attachment; filename*=UTF-8''%GG"},{'content-length':String(max+1)},{'content-length':'9'},{'content-length':'0'}])await assert.rejects(read(new Response('abc',{headers:{...headers,...patch}})),/HR_DOWNLOAD_RESPONSE_INVALID/);
});
test('chunked oversize fails without returning a blob; consumed chunk memory erased',async()=>{
 let cancelled=false;const chunk=new Uint8Array(max+1).fill(42);
 const stream=new ReadableStream({start(c){c.enqueue(chunk);},cancel(){cancelled=true;}});
 await assert.rejects(read(new Response(stream,{headers})),/HR_DOWNLOAD_RESPONSE_INVALID/);assert.equal(cancelled,true);assert.equal(chunk.every(v=>v===0),true);
});
test('abort during delayed response cancels stream, never returns partially downloaded bytes',async()=>{
 const abort=new AbortController();let cancelled=false;const stream=new ReadableStream({start(c){c.enqueue(new Uint8Array([1,2,3]));},cancel(){cancelled=true;}});
 const pending=read(new Response(stream,{headers}),abort.signal);abort.abort();await assert.rejects(pending,/HR_DOWNLOAD_RESPONSE_INVALID/);assert.equal(cancelled,true);
});
