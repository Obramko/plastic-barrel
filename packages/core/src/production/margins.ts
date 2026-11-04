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
