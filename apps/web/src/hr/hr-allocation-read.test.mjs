import test from 'node:test';
import assert from 'node:assert/strict';
import {currentAllocationRead as current} from './hr-allocation-read.ts';
const data={items:[{id:'A'}],nextAfter:null};
const ready={isSuccess:true,isError:false,isFetching:false,isPaused:false,data};
test('fresh authorized Project or allocation page retains exact evidence',()=>{
 assert.equal(current(ready,true),data);
 assert.deepEqual(current({...ready,data:{items:[],nextAfter:null}},true),{items:[],nextAfter:null});
});
test('permission loss, failed, paused and active reads withhold retained evidence',()=>{
 assert.equal(current(ready,false),undefined);
 for(const flags of [{isSuccess:false},{isError:true},{isFetching:true},{isPaused:true},{data:undefined}])assert.equal(current({...ready,...flags},true),undefined);
});
