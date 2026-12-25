import assert from 'node:assert/strict';
import test from 'node:test';
import {registrationLock} from './hr-registration-lock.ts';
test('an unresolved registration outlives its form, per user and Company',()=>{
  registrationLock('user-a','company-a').begin();
  registrationLock('user-a','company-a').settle();
  assert.equal(registrationLock('user-a','company-a').held(),true);
  for(const [user,company] of [['user-b','company-a'],['user-a','company-b']])assert.equal(registrationLock(user,company).held(),false);
  registrationLock('user-a','company-a').release();
  assert.equal(registrationLock('user-a','company-a').held(),false);
});
test('a request still in flight cannot be released',()=>{
  const lock=registrationLock('user-c','company-a');
  assert.equal(lock.idle(),true);lock.begin();assert.equal(lock.idle(),false);
  lock.release();assert.equal(lock.held(),true);
  lock.settle();assert.equal(lock.idle(),true);assert.equal(lock.held(),true);
  lock.release();assert.equal(lock.held(),false);
  lock.settle();lock.release();assert.equal(lock.held(),false);
});
