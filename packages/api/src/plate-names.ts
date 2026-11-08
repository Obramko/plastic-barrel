/** The words of a file or plate name: no folder, no `.gcode`, lower case, letters and digits only. */
function words(name: string): string[] {
  const file = name.slice(name.lastIndexOf('/') + 1).replace(/\.gcode$/i, '');
  return file
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '' && !/^v\d+$/.test(word));
}

/** The length of the longest common subsequence of two strings. */
function commonLength(a: string, b: string): number {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const left of a) {
    const next = [0];
    for (let j = 0; j < b.length; j += 1) {
      next.push(left === b[j] ? (row[j] ?? 0) + 1 : Math.max(row[j + 1] ?? 0, next[j] ?? 0));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

/** Two words match when they are equal or one begins the other (`handle`, `handles`). */
function sameWord(a: string, b: string): boolean {
  return a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a)));
}

/**
 * How near a plate's name is to a file's name, from 0 to 1: the share of words they have in common
 * and the share of letters they have in common in order, so a name that was shortened, reordered or
 * given a version still lands near its plate.
 */
export function nameSimilarity(file: string, plate: string): number {
  const a = words(file);
  const b = words(plate);
  if (a.length === 0 || b.length === 0) return 0;
  const left = [...b];
  let shared = 0;
  for (const word of a) {
    const at = left.findIndex((candidate) => sameWord(candidate, word));
    if (at === -1) continue;
    left.splice(at, 1);
    shared += 1;
  }
  const wordScore = (2 * shared) / (a.length + b.length);
  const x = a.join('');
  const y = b.join('');
  const letterScore = (2 * commonLength(x, y)) / (x.length + y.length);
  return 0.6 * wordScore + 0.4 * letterScore;
}

/** The plate names, the one nearest the file's name first; names equally near keep alphabetical order. */
export function nearestNames(file: string, names: readonly string[]): string[] {
  return names
    .map((name) => ({ name, score: nameSimilarity(file, name) }))
    .sort((x, y) => y.score - x.score || x.name.localeCompare(y.name))
    .map(({ name }) => name);
}
