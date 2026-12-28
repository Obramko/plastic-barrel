import type { Margin } from './model.ts';

/** The parts a batch of `kits` needs from a line of `quantityPerKit`, before any margin. */
export function requiredFor(kits: number, quantityPerKit: number): number {
  return kits * quantityPerKit;
}

/**
 * The extra parts a margin adds to a batch (M2a spec 2.2): a percentage of the batch's parts rounded
 * up, or a fixed count whatever the batch size; 0 without a margin.
 */
export function marginFor(margin: Margin, kits: number, quantityPerKit: number): number {
  if (margin === null) return 0;
  if (margin.kind === 'count') return margin.value;
  return Math.ceil((kits * quantityPerKit * margin.value) / 100);
}

/**
 * The margin of two lines that become one (merging parts spec 3): it gives as many extra parts as the
 * two did, up to the rounding of a percentage. A count and a percentage do not fit in one margin: the
 * percentage stays, over both quantities, and `exact` is false.
 */
export function joinMargins(
  a: { margin: Margin; quantity: number },
  b: { margin: Margin; quantity: number },
): { margin: Margin; exact: boolean } {
  const kinds = new Set([a.margin?.kind, b.margin?.kind]);
  if (!kinds.has('percent')) {
    if (!kinds.has('count')) return { margin: null, exact: true };
    const value = (a.margin?.value ?? 0) + (b.margin?.value ?? 0);
    return { margin: { kind: 'count', value }, exact: true };
  }
  const share = ({ margin, quantity }: typeof a) =>
    margin?.kind === 'percent' ? margin.value * quantity : 0;
  const value = Math.ceil((share(a) + share(b)) / (a.quantity + b.quantity));
  return { margin: { kind: 'percent', value }, exact: !kinds.has('count') };
}
