import { Trans, useLingui } from '@lingui/react/macro';
import { Button as AriaButton } from 'react-aria-components';
import { Button } from '../../ui/Button.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select } from '../../ui/Select.tsx';
import { hexOf, SearchBox, Swatch } from '../production/bits.tsx';
import type { SpoolList } from '../production/queries.ts';

/** The choice "every value" of a filter. */
export const ALL = 'all';

export interface SpoolFilterValues {
  search: string;
  /** A material, or `ALL`. */
  material: string;
  /** A maker, or `ALL`. */
  maker: string;
  /** A named colour's name, or `ALL`. */
  colour: string;
  state: 'all' | 'new' | 'started';
}

/** Every filter off: what "Reset filters" goes back to. */
export const NO_FILTERS: SpoolFilterValues = {
  search: '',
  material: ALL,
  maker: ALL,
  colour: ALL,
  state: 'all',
};

export interface SpoolFiltersProps {
  values: SpoolFilterValues;
  onChange: (values: SpoolFilterValues) => void;
  materials: readonly string[];
  makers: readonly string[];
  /** Named colours for the colour list. */
  colourNames: readonly string[];
  /**
   * Quick colour chips with their spool counts. Given on a farm with many spools, where they replace
   * the colour list and a "found N of M" line with a reset appears.
   */
  chips?: SpoolList['colours'];
  found: number;
  total: number;
}

/**
 * Search and filters of the spool picker (M2a spec 2.9): material, maker, colour and the spool state.
 * The search and filters run on the server.
 */
export function SpoolFilters({
  values,
  onChange,
  materials,
  makers,
  colourNames,
  chips,
  found,
  total,
}: SpoolFiltersProps) {
  const { t } = useLingui();
  const set = (change: Partial<SpoolFilterValues>) => onChange({ ...values, ...change });
  const options = (list: readonly string[], current: string) => [
    { id: ALL, label: t`All` },
    ...[...new Set([...list, ...(current === ALL ? [] : [current])])]
      .sort()
      .map((value) => ({ id: value, label: value })),
  ];
  return (
    <div className="flex flex-col gap-3">
      <SearchBox
        label={t`Search spools: number, name, colour`}
        value={values.search}
        onChange={(search) => set({ search })}
      />
      {chips !== undefined && chips.length > 0 && (
        <ul aria-label={t`Colours`} className="m-0 flex list-none flex-wrap gap-2 p-0">
          {chips.map((chip) => {
            const pressed = values.colour === chip.name;
            const hex = hexOf(chip.hex);
            return (
              <li key={chip.name}>
                <AriaButton
                  aria-pressed={pressed}
                  onPress={() => set({ colour: pressed ? ALL : chip.name })}
                  className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-3 text-label outline-brass-hi data-[focus-visible]:outline-2 desk:min-h-9 ${pressed ? 'border-brass/60 bg-brass-tint text-brass-hi' : 'border-control-edge text-text hover:bg-surface-hover'}`}
                >
                  <Swatch hexes={hex === null ? [] : [hex]} />
                  {chip.name}
                  <span className="mono text-meta text-muted">{chip.count}</span>
                </AriaButton>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-3">
        <Select
          label={t`Material`}
          options={options(materials, values.material)}
          value={values.material}
          onChange={(material) => set({ material })}
        />
        <Select
          label={t`Maker`}
          options={options(makers, values.maker)}
          value={values.maker}
          onChange={(maker) => set({ maker })}
        />
        {chips === undefined && (
          <Select
            label={t`Colour`}
            options={options(colourNames, values.colour)}
            value={values.colour}
            onChange={(colour) => set({ colour })}
          />
        )}
      </div>
      <SegmentedControl
        label={t`Spool`}
        options={[
          { id: 'all', label: t`All` },
          { id: 'new', label: t`New` },
          { id: 'started', label: t`Started` },
        ]}
        value={values.state}
        onChange={(state) => set({ state })}
      />
      {chips !== undefined && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="m-0 font-medium" aria-live="polite">
            <Trans>
              Found {found} of {total} spools
            </Trans>
          </p>
          <Button variant="quiet" onPress={() => onChange(NO_FILTERS)}>
            <Trans>Reset filters</Trans>
          </Button>
        </div>
      )}
    </div>
  );
}
