import assert from 'node:assert/strict';
import test from 'node:test';
import { safeHrEmploymentRevision } from './hr1a-employment-revision.mjs';
const valid = { id:'synthetic-revision', version:1, payBasis:'MONTHLY', employmentForm:'PERMANENT',
  siteKind:'SITE', startDate:'2026-11-01', endDate:null, projectId:null, createdAt:'2026-11-01T00:00:00.000Z' };
test('accepts masked operational revision with nullable or populated fields', () => {
  assert.equal(safeHrEmploymentRevision(valid), true);
  assert.equal(safeHrEmploymentRevision({...valid, endDate:'2026-11-30', projectId:'synthetic-project'}), true);
});
test('rejects nested private content in every operational field', () => {
  for (const key of Object.keys(valid)) {
    for (const value of [{ syntheticSecret:'not-operational' }, ['synthetic-secret']]) {
      assert.equal(safeHrEmploymentRevision({...valid,[key]:value}), false, key);
    }
  }
});
test('requires exact projection and nonempty scalar values', () => {
  for (const key of Object.keys(valid)) {
    const copy = {...valid}; delete copy[key];
    assert.equal(safeHrEmploymentRevision(copy), false, key);
    assert.equal(safeHrEmploymentRevision({...valid,[key]:''}), false, key);
  }
  assert.equal(safeHrEmploymentRevision({...valid, reason:'synthetic-private'}), false);
  for (const version of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1,'1',null]) {
    assert.equal(safeHrEmploymentRevision({...valid,version}), false);
  }
});
