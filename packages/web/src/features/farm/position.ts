/** A place on the shelf: `x` is the column from 0, `y` the row from 0 (spec 4.8). */
export interface Position {
  x: number;
  y: number;
}

/** The largest index the API accepts for a row or a column. */
const MAX_INDEX = 999;

/** Rows are lettered like spreadsheet columns: A … Z, AA, AB … */
export function rowLabel(y: number): string {
  let label = '';
  let rest = y + 1;
  while (rest > 0) {
    const digit = (rest - 1) % 26;
    label = String.fromCharCode(65 + digit) + label;
    rest = Math.floor((rest - 1) / 26);
  }
  return label;
}

/** "B3" for row B, column 3: the label printed on the shelf. */
export function formatPosition(position: Position): string {
  return `${rowLabel(position.y)}${position.x + 1}`;
}

/** Reads "B3" (any case, spaces around allowed); null when the text is not a position. */
export function parsePosition(text: string): Position | null {
  const match = /^([a-z]{1,2})(\d{1,3})$/i.exec(text.trim());
  if (match === null) return null;
  const [, letters = '', digits = ''] = match;
  let y = 0;
  for (const letter of letters.toUpperCase()) y = y * 26 + (letter.charCodeAt(0) - 64);
  y -= 1;
  const x = Number(digits) - 1;
  if (x < 0 || x > MAX_INDEX || y > MAX_INDEX) return null;
  return { x, y };
}
