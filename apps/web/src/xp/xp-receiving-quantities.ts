type Quantities = { observedQuantity: string; goodQuantity: string };
type Allocation = { input: Quantities & { condition: string; note: string }; ordered: string | null };

function fourPlaceUnits(value: string): bigint | null {
  if (!/^(?:0|[1-9]\d{0,13})(?:\.\d{1,4})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(4, '0'));
}

export function quantitiesConserve(physical: Quantities | undefined, allocations: Allocation[]): boolean {
  if (!physical || allocations.length === 0) return false;

  let allocatedObserved = 0n;
  let allocatedGood = 0n;
  for (const { input, ordered } of allocations) {
    const observed = fourPlaceUnits(input.observedQuantity);
    const good = fourPlaceUnits(input.goodQuantity);
    const ceiling = ordered === null ? null : fourPlaceUnits(ordered);
    if (observed === null || observed <= 0n || good === null || ceiling === null ||
        good > observed || good > ceiling || !input.note.trim() ||
        (input.condition === 'NORMAL' && observed !== good)) return false;

    allocatedObserved += observed;
    allocatedGood += good;
  }
  return fourPlaceUnits(physical.observedQuantity) === allocatedObserved &&
    fourPlaceUnits(physical.goodQuantity) === allocatedGood;
}
