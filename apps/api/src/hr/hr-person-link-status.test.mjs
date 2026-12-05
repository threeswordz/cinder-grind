import assert from 'node:assert/strict';
import test from 'node:test';
import {personLinkStatus as status} from './hr-person-link-status.ts';
test('pair classification never returns the private person identity',()=>{
  const shared='synthetic-person-id';assert.equal(status(shared,shared),'LINKED');assert.equal(status(shared,'other'),'SEPARATE_GROUPS');
  for(const [a,b] of [[null,null],[shared,null],[null,shared]])assert.equal(status(a,b),'NOT_LINKED');
});
