import assert from 'node:assert/strict';
import test from 'node:test';

import { dueLabel, pageCount } from '../equipment/tools-out.ts';

test('a tool says how late it is, or when it is due', () => {
  const today = '2026-12-26';
  assert.equal(dueLabel({ dueOn: '2026-12-25T00:00:00.000Z', daysOverdue: 1 }, today), '1 day late');
  assert.equal(dueLabel({ dueOn: '2026-11-26T00:00:00.000Z', daysOverdue: 30 }, today), '30 days late');
  assert.equal(dueLabel({ dueOn: '2026-12-26T00:00:00.000Z', daysOverdue: 0 }, today), 'Due today');
  assert.equal(dueLabel({ dueOn: '2026-12-27T00:00:00.000Z', daysOverdue: 0 }, today), 'Due 2026-12-27');
});

test('the last page is reachable and an empty list still has one page', () => {
  assert.deepEqual([0, 1, 50, 51, 100, 101].map((n) => pageCount(n, 50)), [1, 1, 1, 2, 2, 3]);
});
