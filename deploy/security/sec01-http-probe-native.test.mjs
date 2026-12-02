import assert from 'node:assert/strict';
import test from 'node:test';
import {assertDisposableTarget} from './sec01-http-probe-native.mjs';
const valid={NODE_ENV:'test',SECURITY_DISPOSABLE_ACK:'YES',DATABASE_URL:'postgresql://synthetic:synthetic@127.0.0.1:5432/erp_security_r2_123456abcdef?schema=public'};
test('native probe requires dedicated exact local database and explicit synthetic acknowledgment',()=>{assert.equal(assertDisposableTarget(valid),'erp_security_r2_123456abcdef');for(const patch of [{NODE_ENV:'production'},{SECURITY_DISPOSABLE_ACK:'NO'},{DATABASE_URL:valid.DATABASE_URL.replace('127.0.0.1','example.invalid')},{DATABASE_URL:valid.DATABASE_URL.replace('erp_security_r2_123456abcdef','construction_erp')},{DATABASE_URL:valid.DATABASE_URL+'&host=remote'},{XP_MIGRATION_DATABASE_URL:'synthetic-not-allowed'}])assert.throws(()=>assertDisposableTarget({...valid,...patch}));});
