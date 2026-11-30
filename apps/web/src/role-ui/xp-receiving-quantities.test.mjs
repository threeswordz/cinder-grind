import assert from 'node:assert/strict';
import test from 'node:test';
import { quantitiesConserve } from '../xp/xp-receiving-quantities.ts';

const qty = (observedQuantity, goodQuantity = observedQuantity) => ({ observedQuantity, goodQuantity });
const allocation = (observed, good, ordered, condition = 'NORMAL') => ({
  input: { ...qty(observed, good), condition, note: 'Synthetic delivery' }, ordered,
});

test('central, direct and partial receiving conserve exact purchase quantities', () => {
  assert(quantitiesConserve(qty('20.0000'), [allocation('18', '18', '18'), allocation('2', '2', '2')]));
  for (const [received, ordered] of [['18', '18'], ['2', '2'], ['10', '18'], ['8', '18']]) {
    assert(quantitiesConserve(qty(received), [allocation(received, received, ordered)]));
  }
  assert(quantitiesConserve(qty('0.3'), [allocation('0.1', '0.1', '1'), allocation('0.2', '0.2', '1')]));
});

test('mismatch, excess, invalid precision and undocumented damage cannot be submitted', () => {
  assert(!quantitiesConserve(qty('19'), [allocation('18', '18', '18'), allocation('2', '2', '2')]));
  assert(!quantitiesConserve(qty('19'), [allocation('19', '19', '18')]));
  assert(!quantitiesConserve(qty('1.00001'), [allocation('1.00001', '1.00001', '18')]));
  assert(!quantitiesConserve(qty('2', '1'), [allocation('2', '1', '2')]));
  assert(quantitiesConserve(qty('2', '1'), [allocation('2', '1', '2', 'DAMAGED')]));
  assert(!quantitiesConserve(qty('0'), [allocation('0', '0', '2')]));
});
