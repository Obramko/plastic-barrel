import type { PartRole } from './model.ts';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Which colour of the part that stays each colour of a part merged into it is, as nobody said
 * otherwise (merging parts spec 1): the one of the same name, and the rest in their order. Null for
 * parts with different numbers of colours.
 */
export function pairColours(
  from: ReadonlyArray<Pick<PartRole, 'id' | 'name'>>,
  into: ReadonlyArray<Pick<PartRole, 'id' | 'name'>>,
): Map<string, string> | null {
  if (from.length !== into.length) return null;
  const pairs = new Map<string, string>();
  const free = [...into];
  for (const role of from) {
    const at = free.findIndex((other) => same(other.name, role.name));
    const [target] = at === -1 ? [] : free.splice(at, 1);
    if (target !== undefined) pairs.set(role.id, target.id);
  }
  for (const role of from) {
    const target = pairs.has(role.id) ? undefined : free.shift();
    if (target !== undefined) pairs.set(role.id, target.id);
  }
  return pairs;
}
