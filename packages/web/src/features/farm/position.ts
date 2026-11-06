/** A cell in a place: the row and the column, both counted from 0 (spec 3.1a). */
export interface Cell {
  row: number;
  column: number;
}

/** Rows are lettered like spreadsheet columns: A … Z, AA, AB … */
export function rowLabel(row: number): string {
  let label = '';
  let rest = row + 1;
  while (rest > 0) {
    const digit = (rest - 1) % 26;
    label = String.fromCharCode(65 + digit) + label;
    rest = Math.floor((rest - 1) / 26);
  }
  return label;
}

/** "B3" for row B, column 3: the label printed on the place. */
export function formatCell(cell: Cell): string {
  return `${rowLabel(cell.row)}${cell.column + 1}`;
}

/** "Cat tower B3": the place and the cell, where the place is not clear from the context. */
export function formatPlace(place: Cell & { name: string }): string {
  return `${place.name} ${formatCell(place)}`;
}

/**
 * The cell's name where the size of its place is known: "B3", or only the column ("2") in a place
 * of one row, only the row ("C") in a place of one column, and nothing in a place of one cell.
 */
export function shortCell(size: { rows: number; columns: number }, cell: Cell): string {
  const row = size.rows > 1 ? rowLabel(cell.row) : '';
  const column = size.columns > 1 ? String(cell.column + 1) : '';
  return `${row}${column}`;
}

/**
 * "Cat tower B2": a printer's place and its cell, the cell as short as the place's size allows, or
 * the place alone where it has one cell. Null for a printer without a place.
 */
export function placeText(
  place: (Cell & { id: string; name: string }) | null,
  places: readonly { id: string; rows: number; columns: number }[],
): string | null {
  if (place === null) return null;
  const size = places.find((candidate) => candidate.id === place.id);
  const cell = size === undefined ? '' : shortCell(size, place);
  return cell === '' ? place.name : `${place.name} ${cell}`;
}

/** "Cat tower · B2", or only the name where the place has one cell. */
export function placeLine(
  place: Cell & { id: string; name: string },
  places: readonly { id: string; rows: number; columns: number }[],
): string {
  const size = places.find((candidate) => candidate.id === place.id);
  const cell = size === undefined ? formatCell(place) : shortCell(size, place);
  return cell === '' ? place.name : `${place.name} · ${cell}`;
}

/** "1:2" for row 1, column 2: a key for a cell in maps and selects. */
export function cellKey(cell: Cell): string {
  return `${cell.row}:${cell.column}`;
}

/**
 * The cells of a place that no printer but `except` stands in, row by row. `except` is the printer
 * being moved, so its own cell counts as free.
 */
export function freeCells(
  place: { id: string; rows: number; columns: number },
  printers: readonly { id: string; place: (Cell & { id: string }) | null }[],
  except?: string,
): Cell[] {
  const taken = new Set(
    printers
      .filter((other) => other.id !== except && other.place?.id === place.id)
      .map((other) => (other.place === null ? '' : cellKey(other.place))),
  );
  return Array.from({ length: place.rows * place.columns }, (_, index) => ({
    row: Math.floor(index / place.columns),
    column: index % place.columns,
  })).filter((cell) => !taken.has(cellKey(cell)));
}
