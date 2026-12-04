import { groupObjects, type ObjectGroup } from './describe.tsx';

/** Objects a person picked on the picture of the bed to give them a row of their own. */
export interface ObjectPick {
  /** `pick:` and the first object's name; an object is in one pick at most. */
  key: string;
  names: string[];
}

/** A row of "Which part is each object": a name group or a pick. */
export interface ObjectRow extends ObjectGroup {
  /** The objects' numbers on the bed, from 1 in the file's order. */
  numbers: number[];
  picked: boolean;
}

const PICK = 'pick:';

function labelOf(names: readonly string[]): string {
  return names.length === 1 ? (names[0] ?? '') : `${names[0]} … ${names.at(-1)}`;
}

/**
 * The rows of a file's objects: its name groups (screens README 2) without the picked objects, and
 * a row for each pick, in the file's order of their first objects. A name group left empty goes away.
 */
export function applyPicks(
  objects: ReadonlyArray<{ name: string }>,
  picks: readonly ObjectPick[],
): ObjectRow[] {
  const order = new Map(objects.map(({ name }, index) => [name, index]));
  const position = (name: string) => order.get(name) ?? Number.MAX_SAFE_INTEGER;
  const picked = new Set(picks.flatMap((pick) => pick.names));
  const named = groupObjects(objects.filter(({ name }) => !picked.has(name))).map((group) => ({
    ...group,
    picked: false,
  }));
  const own = picks.map((pick) => {
    const names = [...pick.names].sort((a, b) => position(a) - position(b));
    return { key: pick.key, label: labelOf(names), names, picked: true };
  });
  return [...named, ...own]
    .map((row) => ({ ...row, numbers: row.names.map((name) => position(name) + 1) }))
    .sort((a, b) => (a.numbers[0] ?? 0) - (b.numbers[0] ?? 0));
}

/** The picks with a new one of these objects, taken out of any earlier pick. */
export function addPick(picks: readonly ObjectPick[], names: readonly string[]): ObjectPick[] {
  const taking = new Set(names);
  const kept = picks.flatMap((pick) => {
    const left = pick.names.filter((name) => !taking.has(name));
    return left.length === 0 ? [] : [{ key: `${PICK}${left[0]}`, names: left }];
  });
  if (names.length === 0) return kept;
  return [...kept, { key: `${PICK}${names[0]}`, names: [...names] }];
}

/** The picks without one, whose objects go back to their name groups. */
export function removePick(picks: readonly ObjectPick[], key: string): ObjectPick[] {
  return picks.filter((pick) => pick.key !== key);
}

/**
 * The picks the proposal implies: a name group whose objects it maps to different parts, as a
 * version linked with picks was, keeps the objects of the first object's part and gives each other
 * part's objects a pick, so a file sliced again opens linked as before.
 */
export function proposalPicks(
  objects: ReadonlyArray<{ name: string }>,
  objectMap: ReadonlyArray<{ object: string; partId: string | null; newPartName: string | null }>,
): ObjectPick[] {
  const entries = new Map(objectMap.map((entry) => [entry.object, entry]));
  const signature = (name: string) => {
    const entry = entries.get(name);
    if (entry?.partId != null) return entry.partId;
    if (entry?.newPartName != null) return `new:${entry.newPartName.trim().toLowerCase()}`;
    return 'none';
  };
  let picks: ObjectPick[] = [];
  for (const group of groupObjects(objects)) {
    const buckets = new Map<string, string[]>();
    for (const name of group.names) {
      const key = signature(name);
      buckets.set(key, [...(buckets.get(key) ?? []), name]);
    }
    for (const names of [...buckets.values()].slice(1)) picks = addPick(picks, names);
  }
  return picks;
}

/** "1–3, 5, 7–8": the numbers in runs. */
export function numbersText(numbers: readonly number[]): string {
  const runs: string[] = [];
  let start: number | null = null;
  let last: number | null = null;
  const close = () => {
    if (start === null || last === null) return;
    runs.push(start === last ? String(start) : `${start}–${last}`);
  };
  for (const number of numbers) {
    if (last !== null && number === last + 1) {
      last = number;
      continue;
    }
    close();
    start = number;
    last = number;
  }
  close();
  return runs.join(', ');
}

/**
 * The part choices for rows after picks changed. A row that had a choice keeps it. A new row takes the
 * choice of the row its first object came from: a new part of a row that stays becomes "the new part
 * of that row" (`asPrefix` and its key), anything else is copied. A row that went away hands its
 * choice to the row that took its first object, and rows that named it as their new part follow.
 */
export function carryChoices<C extends { value: string }>(
  before: readonly ObjectRow[],
  after: readonly ObjectRow[],
  choices: Readonly<Record<string, C>>,
  fallback: C,
  { newValue, asPrefix }: { newValue: string; asPrefix: string },
): Record<string, C> {
  const kept = new Set(after.map((row) => row.key));
  const heirs = new Map<string, string>();
  const result: Record<string, C> = {};
  for (const row of after) {
    const own = choices[row.key];
    if (own !== undefined) {
      result[row.key] = own;
      continue;
    }
    const from = before.find((old) => old.names.includes(row.names[0] ?? ''));
    const choice = from === undefined ? undefined : choices[from.key];
    if (from === undefined || choice === undefined) {
      result[row.key] = fallback;
    } else if (kept.has(from.key)) {
      result[row.key] =
        choice.value === newValue ? { ...choice, value: `${asPrefix}${from.key}` } : choice;
    } else {
      result[row.key] = choice;
      if (!heirs.has(from.key)) heirs.set(from.key, row.key);
    }
  }
  for (const [key, choice] of Object.entries(result)) {
    if (!choice.value.startsWith(asPrefix)) continue;
    const target = choice.value.slice(asPrefix.length);
    if (kept.has(target)) continue;
    const heir = heirs.get(target);
    result[key] = heir === undefined ? fallback : { ...choice, value: `${asPrefix}${heir}` };
  }
  return result;
}
