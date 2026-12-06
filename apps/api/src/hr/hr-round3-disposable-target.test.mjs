import assert from 'node:assert/strict';
import test from 'node:test';
import {requireHrRound3DisposableTarget} from './hr-round3-disposable-target.ts';
const raw='postgresql://synthetic:synthetic@127.0.0.1:15432/erp_hr_r3_fixture?schema=public';
const env=(url=raw)=>({NODE_ENV:'test',DATABASE_URL:url,ERP_HR_R3_DISPOSABLE_DATABASE_URL:url});
test('accepts explicitly matched test-only loopback disposable database name',()=>{
  assert.equal(requireHrRound3DisposableTarget(env()),'erp_hr_r3_fixture');
});
test('rejects production mode, missing and mismatched independent pins',()=>{
  for(const value of [{...env(),NODE_ENV:'production'},{...env(),NODE_ENV:undefined},{...env(),ERP_HR_R3_DISPOSABLE_DATABASE_URL:undefined},{...env(),ERP_HR_R3_DISPOSABLE_DATABASE_URL:raw+'x'},{}]) {
    assert.throws(()=>requireHrRound3DisposableTarget(value),/HR_R3_DISPOSABLE_TARGET_REQUIRED/);
  }
});
test('rejects remote, ambiguous and non-disposable connection targets without echoing credentials',()=>{
  for(const url of [raw.replace('127.0.0.1','localhost'),raw.replace('127.0.0.1','192.0.2.1'),raw.replace(':15432',''),raw.replace('erp_hr_r3_fixture','construction_erp'),raw.replace('erp_hr_r3_fixture','erp_hr_r3_%66ixture'),raw+'&host=elsewhere',raw+'#fragment',raw.replace('postgresql:','https:'),raw.replace('synthetic:synthetic@','')]) {
    assert.throws(()=>requireHrRound3DisposableTarget(env(url)),error=>error.message==='HR_R3_DISPOSABLE_TARGET_REQUIRED');
  }
});
