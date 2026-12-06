import test from 'node:test';
import assert from 'node:assert/strict';
import {sanitizeAuditValue} from './audit-value.ts';

test('actual sanitizer redacts raw binary arrays and views, including Prisma-style Bytes',()=>{
 const bytes=new Uint8Array([83,69,67,82,69,84]);
 const buffer=new ArrayBuffer(6);new Uint8Array(buffer).set(bytes);
 const shared=new SharedArrayBuffer(6);new Uint8Array(shared).set(bytes);
 const input={ordinary:bytes,buffer,view:new DataView(buffer),wide:new Uint16Array(buffer),shared,nested:[Buffer.from(bytes),new Uint8Array(shared)]};
 assert.deepEqual(sanitizeAuditValue(input),{ordinary:'[BINARY]',buffer:'[BINARY]',view:'[BINARY]',wide:'[BINARY]',shared:'[BINARY]',nested:['[BINARY]','[BINARY]']});
 assert.deepEqual([...bytes],[83,69,67,82,69,84]);
});
test('ordinary numeric arrays remain audit data rather than binary',()=>{
 assert.deepEqual(sanitizeAuditValue({quantities:[83,69,67],nested:{byteCount:6}}),{quantities:[83,69,67],nested:{byteCount:6}});
});
