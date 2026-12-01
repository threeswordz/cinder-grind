import assert from 'node:assert/strict';
import test from 'node:test';
import {xpDraftCoding} from '../xp/xp-draft-coding.ts';
const options={wbs:[{id:'A'}],costCodes:[{id:'C'}]};
const line={wbsId:'A',costCodeId:'C'};
test('active codes permit saving a draft line',()=>{
 assert.deepEqual(xpDraftCoding(line,options),{wbsValid:true,costCodeValid:true,valid:true});
});
test('unsettled reads and inactive or wrong-project codes block saving',()=>{
 assert.equal(xpDraftCoding(line,undefined).valid,false);
 assert.deepEqual(xpDraftCoding(line,{...options,wbs:[{id:'B'}]}),{wbsValid:false,costCodeValid:true,valid:false});
 assert.deepEqual(xpDraftCoding(line,{...options,costCodes:[]}),{wbsValid:true,costCodeValid:false,valid:false});
});
test('explicit null selections remain optional under the existing API contract',()=>{
 assert.equal(xpDraftCoding({wbsId:null,costCodeId:null},undefined).valid,true);
 assert.equal(xpDraftCoding({...line,wbsId:null},options).valid,true);
 assert.equal(xpDraftCoding({...line,wbsId:''},options).valid,false);
});
test('removing a line does not require active coding on that line',()=>{
 assert.equal(xpDraftCoding({...line,remove:true},undefined).valid,true);
 assert.equal(xpDraftCoding(line,undefined).valid,false);
});
