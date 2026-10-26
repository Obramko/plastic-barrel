import { useLingui } from '@lingui/react/macro';
import type { Place, PrinterView } from '../../app/api.ts';
import { Select } from '../../ui/Select.tsx';
import { type Cell, cellKey, formatCell, freeCells } from './position.ts';

/** Where a printer goes: a place and one of its cells, or no place at all. */
export interface CellChoice {
  placeId: string | null;
  /** The chosen cell key (`row:column`); empty means the first free cell. */
  cell: string;
}

const NO_PLACE = 'none';

/** The placement a choice makes for the API: `{ placeId, row, column }`, or null for no place. */
export function choicePlacement(
  choice: CellChoice,
  places: Place[],
  printers: PrinterView[],
  except?: string,
): { placement: { placeId: string; row: number; column: number } | null; full: Place | null } {
  const place = places.find((candidate) => candidate.id === choice.placeId) ?? null;
  if (place === null) return { placement: null, full: null };
  const free = freeCells(place, printers, except);
  const cell: Cell | undefined =
    free.find((candidate) => cellKey(candidate) === choice.cell) ?? free[0];
  if (cell === undefined) return { placement: null, full: place };
  return { placement: { placeId: place.id, row: cell.row, column: cell.column }, full: null };
}

export interface CellPickerProps {
  value: CellChoice;
  onChange: (value: CellChoice) => void;
  places: Place[];
  printers: PrinterView[];
  /** The printer being placed, whose own cell counts as free. */
  except?: string;
}

/** A place, then one of its free cells: the way to put a printer somewhere without dragging it. */
export function CellPicker({ value, onChange, places, printers, except }: CellPickerProps) {
  const { t } = useLingui();
  const place = places.find((candidate) => candidate.id === value.placeId) ?? null;
  const options =
    place === null
      ? []
      : freeCells(place, printers, except).map((cell) => ({
          id: cellKey(cell),
          label: formatCell(cell),
        }));
  const chosen = options.some((option) => option.id === value.cell)
    ? value.cell
    : (options[0]?.id ?? '');

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Select
        label={t`Place`}
        value={place?.id ?? NO_PLACE}
        onChange={(id) => onChange({ placeId: id === NO_PLACE ? null : id, cell: '' })}
        options={[
          { id: NO_PLACE, label: t`No place` },
          ...places.map((candidate) => ({ id: candidate.id, label: candidate.name })),
        ]}
      />
      {options.length > 0 && (
        <Select
          label={t`Cell`}
          value={chosen}
          onChange={(cell) => onChange({ placeId: value.placeId, cell })}
          options={options}
        />
      )}
    </div>
  );
}
