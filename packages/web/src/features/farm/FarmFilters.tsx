import { Close, Filter } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { CheckboxGroup, Dialog, DialogTrigger, Label, Popover } from 'react-aria-components';
import { type Place, type PrinterView, useApi } from '../../app/api.ts';
import type { Device } from '../../app/device.ts';
import { locationsQuery } from '../../app/locations.ts';
import { modelsQuery } from '../../app/models.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Select, type SelectOption } from '../../ui/Select.tsx';
import {
  activeFilters,
  type FilterFacts,
  matches,
  NONE,
  type PrinterListSearch,
  STATE_GROUPS,
  type StateGroup,
  stateCounts,
  stateList,
} from './farmFilters.ts';
import { useLegendEntries } from './status.ts';

const ALL = '';

/** The options of each filter, and whether the filter is offered at all (spec {2.3}). */
interface FilterChoices {
  place: SelectOption[];
  model: SelectOption[];
  tag: SelectOption[];
}

/** Whether some option of a filter keeps some printers and drops others: one that cannot is hidden. */
function narrows(
  options: SelectOption[],
  printers: readonly PrinterView[],
  pass: (printer: PrinterView, id: string) => boolean,
): boolean {
  return options.some((option) => {
    const kept = printers.filter((printer) => pass(printer, option.id)).length;
    return kept > 0 && kept < printers.length;
  });
}

function useFilterChoices(
  printers: readonly PrinterView[],
  places: readonly Place[],
  facts: FilterFacts,
  search: PrinterListSearch,
): FilterChoices {
  const { t } = useLingui();
  const api = useApi();
  const locations = useQuery(locationsQuery(api)).data ?? [];
  const models = useQuery(modelsQuery(api)).data ?? [];
  const unplaced = printers.some((printer) => printer.place === null);

  const placeOptions: SelectOption[] = [];
  if (locations.length < 2) {
    placeOptions.push(...places.map((place) => ({ id: place.id, label: place.name })));
    if (unplaced) placeOptions.push({ id: NONE, label: t`Unplaced` });
  } else {
    for (const location of locations) {
      placeOptions.push({
        id: location.id,
        label: t`All of ${location.name}`,
        section: location.name,
      });
      for (const place of places.filter((one) => one.locationId === location.id)) {
        placeOptions.push({ id: place.id, label: place.name, section: location.name });
      }
      if (unplaced && location.isDefault) {
        placeOptions.push({ id: NONE, label: t`Unplaced`, section: location.name });
      }
    }
  }

  const modelIds = new Set(printers.map((printer) => facts.modelOf(printer) ?? NONE));
  const modelOptions: SelectOption[] = [
    ...models
      .filter((model) => modelIds.has(model.id))
      .map((model) => ({ id: model.id, label: model.name }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    ...(modelIds.has(NONE) ? [{ id: NONE, label: t`No model` }] : []),
  ];
  const tagOptions = [...new Set(printers.flatMap((printer) => printer.tags))]
    .sort()
    .map((tag) => ({ id: tag, label: tag }));

  const offered = (key: 'place' | 'model' | 'tag', options: SelectOption[]): SelectOption[] =>
    search[key] !== undefined ||
    narrows(options, printers, (printer, id) => {
      const one: PrinterListSearch = {};
      one[key] = id;
      return matches(printer, one, facts);
    })
      ? options
      : [];
  return {
    place: offered('place', placeOptions),
    model: offered('model', modelOptions),
    tag: offered('tag', tagOptions),
  };
}

export interface FarmFiltersProps {
  /** Every printer of the farm; the filters narrow them. */
  printers: readonly PrinterView[];
  places: readonly Place[];
  facts: FilterFacts;
  /** The filters in use, values that no longer exist already dropped. */
  search: PrinterListSearch;
  onChange: (next: PrinterListSearch) => void;
  device: Device;
  /** How many printers the filters keep, for the phone panel's "Show N". */
  shown: number;
}

function without(search: PrinterListSearch, key: keyof PrinterListSearch): PrinterListSearch {
  const { [key]: _gone, ...rest } = search;
  return rest;
}

function withValue(
  search: PrinterListSearch,
  key: keyof PrinterListSearch,
  value: string,
): PrinterListSearch {
  return value === ALL ? without(search, key) : { ...search, [key]: value };
}

function Fields({
  printers,
  facts,
  search,
  onChange,
  choices,
}: Omit<FarmFiltersProps, 'places' | 'device' | 'shown'> & { choices: FilterChoices }) {
  const { t } = useLingui();
  const entries = useLegendEntries();
  const counts = stateCounts(printers, search, facts);
  const select = (key: 'place' | 'model' | 'tag', label: string, options: SelectOption[]) =>
    options.length > 0 && (
      <Select
        layout="stacked"
        label={label}
        value={search[key] ?? ALL}
        onChange={(value) => onChange(withValue(search, key, value))}
        options={[{ id: ALL, label: t`All` }, ...options]}
      />
    );
  // The panel names what the fields filter, so their labels take the size of fields in a group.
  return (
    <InGroupContext.Provider value={true}>
      <div className="flex flex-col gap-4">
        {select('place', t`Place`, choices.place)}
        {select('model', t`Model`, choices.model)}
        <CheckboxGroup
          value={stateList(search.state)}
          onChange={(ticked) =>
            onChange(
              withValue(
                search,
                'state',
                STATE_GROUPS.filter((group) => ticked.includes(group)).join(','),
              ),
            )
          }
          className="flex flex-col"
        >
          <Label className="pb-1 font-semibold text-label">
            <Trans>State</Trans>
          </Label>
          {STATE_GROUPS.map((group) => {
            const entry = entries.find((one) => one.key === group);
            const look = entry?.icons[0];
            return (
              <Checkbox key={group} value={group} className="w-full">
                {look !== undefined && (
                  <look.icon size={16} aria-hidden="true" className={`shrink-0 ${look.tone}`} />
                )}
                <span className="min-w-0 flex-1">{entry?.label ?? group}</span>
                <span className="mono text-muted">{counts.get(group) ?? 0}</span>
              </Checkbox>
            );
          })}
        </CheckboxGroup>
        {select('tag', t`Tag`, choices.tag)}
      </div>
    </InGroupContext.Provider>
  );
}

/**
 * The "Filters" button beside the style menu (spec {3.1}): a popover that applies each change at once
 * on a computer, a panel from the bottom with "Show N" on a phone. Nothing when no filter is offered.
 */
export function FiltersButton(props: FarmFiltersProps) {
  const { t } = useLingui();
  const { search, onChange, device, shown } = props;
  const choices = useFilterChoices(props.printers, props.places, props.facts, search);
  const [open, setOpen] = useState(false);
  const count = activeFilters(search);
  const label = (
    <>
      <Filter size={16} aria-hidden="true" className="text-muted" />
      <Trans>Filters</Trans>
      {count > 0 && (
        <>
          <span
            aria-hidden="true"
            className="mono inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-brass px-1.5 text-meta text-on-brass"
          >
            {count}
          </span>
          <span className="sr-only">
            , {t({ message: plural(count, { one: '# in use', other: '# in use' }) })}
          </span>
        </>
      )}
    </>
  );
  const clear = (
    <Button variant="quiet" className="self-start px-0" onPress={() => onChange({})}>
      <Close size={16} aria-hidden="true" />
      <Trans>Clear all</Trans>
    </Button>
  );
  const fields = <Fields {...props} choices={choices} />;

  if (device === 'phone') {
    return (
      <>
        <Button variant="plain" className="px-3" onPress={() => setOpen(true)}>
          {label}
        </Button>
        <Modal title={t`Filters`} isOpen={open} onOpenChange={setOpen}>
          {fields}
          {count > 0 && clear}
          <Button variant="brass" size="lg" onPress={() => setOpen(false)}>
            {t({ message: plural(shown, { one: 'Show #', other: 'Show #' }) })}
          </Button>
        </Modal>
      </>
    );
  }
  return (
    <DialogTrigger>
      <Button variant="plain" className="px-3">
        {label}
      </Button>
      <Popover
        placement="bottom end"
        className="surface max-h-[80dvh] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto shadow-surface"
      >
        <Dialog aria-label={t`Filters`} className="flex flex-col gap-4 p-4 outline-none">
          {fields}
          {count > 0 && clear}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

/** The filters in use, each a chip whose cross clears it (spec {3.4}). */
export function FilterChips({
  printers,
  places,
  facts,
  search,
  onChange,
}: Omit<FarmFiltersProps, 'device' | 'shown'>) {
  const { t } = useLingui();
  const choices = useFilterChoices(printers, places, facts, search);
  const entries = useLegendEntries();
  const name = (options: SelectOption[], id: string | undefined) =>
    options.find((option) => option.id === id)?.label ?? id ?? '';
  const states = stateList(search.state)
    .map((group: StateGroup) => entries.find((entry) => entry.key === group)?.label ?? group)
    .join(', ');
  const chips: { key: keyof PrinterListSearch; text: string }[] = [
    ...(search.place === undefined
      ? []
      : [{ key: 'place' as const, text: t`Place: ${name(choices.place, search.place)}` }]),
    ...(search.model === undefined
      ? []
      : [{ key: 'model' as const, text: t`Model: ${name(choices.model, search.model)}` }]),
    ...(search.state === undefined ? [] : [{ key: 'state' as const, text: t`State: ${states}` }]),
    ...(search.tag === undefined ? [] : [{ key: 'tag' as const, text: t`Tag: ${search.tag}` }]),
  ];
  if (chips.length === 0) return null;
  return (
    <ul aria-label={t`Filters in use`} className="m-0 flex list-none flex-wrap gap-2 p-0">
      {chips.map((chip) => (
        <li key={chip.key} className="min-w-0">
          <Button
            variant="plain"
            className="max-w-full px-3"
            aria-label={t`Clear the filter ${chip.text}`}
            onPress={() => onChange(without(search, chip.key))}
          >
            <span className="truncate">{chip.text}</span>
            <Close size={16} aria-hidden="true" className="shrink-0 text-muted" />
          </Button>
        </li>
      ))}
    </ul>
  );
}
