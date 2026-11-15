import { Checkmark, ChevronDown } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import {
  Button,
  ComboBox,
  FieldError,
  Input,
  type Key,
  ListBox,
  ListBoxItem,
  Popover,
  Text,
  useFilter,
} from 'react-aria-components';
import { FieldLabel } from './FieldLabel.tsx';
import {
  matchedFormerName,
  resolveZone,
  useZoneList,
  zoneLabel,
  zoneOption,
  zoneOptions,
  zoneSearchText,
} from './timeZones.ts';

/** "UTC+05:30" at `now`, or null where the browser cannot say. */
function zoneOffset(zone: string, now: Date): string | null {
  try {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone: zone,
      timeZoneName: 'longOffset',
    }).formatToParts(now);
    const offset = parts.find((part) => part.type === 'timeZoneName')?.value ?? null;
    return offset === 'GMT' ? 'UTC' : (offset?.replace('GMT', 'UTC') ?? null);
  } catch {
    return null;
  }
}

export interface TimeZoneFieldProps {
  label: string;
  value: string;
  onChange: (zone: string) => void;
  /** Offsets are given for this moment. */
  now: Date;
  description?: ReactNode;
  isRequired?: boolean;
  /** Beside the label, such as the levels a setting can be set at. */
  labelAside?: ReactNode;
}

/**
 * Picks an IANA time zone from a list filtered as you type ("kolk", "new york"). Zones show under
 * their current names and are found by their former ones too ("calcutta"). Any other area and place
 * the browser knows can be typed in; a zone stored under a name the list lacks still shows as chosen.
 */
export function TimeZoneField({
  label,
  value,
  onChange,
  now,
  description,
  isRequired = false,
  labelAside,
}: TimeZoneFieldProps) {
  const { t } = useLingui();
  const { contains } = useFilter({ sensitivity: 'base' });
  // The list arrives just after the field shows; until then it holds the stored zone alone.
  const listed = useZoneList();
  // Offsets change twice a year at most; the hour is fine enough.
  const hour = Math.floor(now.getTime() / 3_600_000);
  // A stored former name ("Asia/Calcutta") selects its entry under the current one.
  const chosen = zoneOption(value) ?? { id: value, name: zoneLabel(value), also: [] };
  // biome-ignore lint/correctness/useExhaustiveDependencies: recomputed by the hour, not the minute, and when the list arrives
  const zones = useMemo(() => {
    const list = zoneOptions();
    return (list.some((zone) => zone.id === chosen.id) ? list : [chosen, ...list]).map((zone) => ({
      ...zone,
      offset: zoneOffset(zone.id, now),
    }));
  }, [chosen.id, hour, listed]);
  const searchText = useMemo(
    () => new Map(zones.map((zone) => [zone.name, zoneSearchText(zone)])),
    [zones],
  );
  const [text, setText] = useState(chosen.name);
  const [unknown, setUnknown] = useState<string | null>(null);
  // The field shows the chosen zone again whenever the value changes from outside.
  useEffect(() => {
    setText(chosen.name);
    setUnknown(null);
  }, [chosen.name]);

  /** Typed text left in the field: a zone the browser knows is taken, anything else is refused. */
  function commitTyped() {
    const zone = resolveZone(text);
    if (zone === null) {
      if (text.trim() === '') setText(chosen.name);
      else setUnknown(text.trim());
      return;
    }
    choose(zone);
  }

  /** Shows the zone in the field in the same update as the choice, so the list stays closed. */
  function choose(zone: string) {
    setUnknown(null);
    setText(zoneLabel(zone));
    if (zone !== value) onChange(zone);
  }

  return (
    <ComboBox
      allowsCustomValue
      selectedKey={chosen.id}
      inputValue={text}
      onInputChange={(next) => {
        setText(next);
        setUnknown(null);
      }}
      onSelectionChange={(key: Key | null) => {
        if (key === null) commitTyped();
        else choose(String(key));
      }}
      isInvalid={unknown !== null}
      isRequired={isRequired}
      defaultFilter={(itemText, input) =>
        contains(searchText.get(itemText) ?? itemText, input.replaceAll('_', ' '))
      }
      className="flex flex-col gap-1.5"
    >
      <FieldLabel isRequired={isRequired} aside={labelAside}>
        {label}
      </FieldLabel>
      <div className="field flex w-full max-w-80 items-center outline-brass-hi has-[input[aria-invalid=true]]:border-err has-[input[data-focus-visible]]:outline-2 has-[input[data-focus-visible]]:outline-offset-2">
        <Input className="min-h-11 min-w-0 grow border-0 bg-transparent px-3 text-text outline-none" />
        <Button className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent text-muted hover:text-text">
          <ChevronDown size={16} aria-hidden="true" />
        </Button>
      </div>
      {description !== undefined && (
        <Text slot="description" className="max-w-prose text-meta text-muted">
          {description}
        </Text>
      )}
      <FieldError className="max-w-prose text-meta text-err">
        {unknown !== null && t`This browser does not know the time zone ${unknown}.`}
      </FieldError>
      <Popover className="surface max-h-80 min-w-(--trigger-width) overflow-auto p-1 shadow-surface">
        {/* The typed text decides which former name an entry shows, so it re-renders the items. */}
        <ListBox items={zones} dependencies={[text]} className="outline-none">
          {(zone) => (
            <ListBoxItem
              id={zone.id}
              textValue={zone.name}
              className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-control px-3 text-text outline-none data-[focused]:bg-surface-hover data-[focused]:shadow-[inset_0_0_0_1px_var(--color-control-edge)] desk:min-h-9"
            >
              {({ isSelected }) => {
                const former = matchedFormerName(zone, text);
                return (
                  <>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{zone.name}</span>
                      {former !== undefined && (
                        <span className="truncate text-meta text-muted">{t`formerly ${former}`}</span>
                      )}
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      {zone.offset !== null && (
                        <span className="mono text-meta text-muted">{zone.offset}</span>
                      )}
                      {isSelected && (
                        <Checkmark size={16} aria-hidden="true" className="text-muted" />
                      )}
                    </span>
                  </>
                );
              }}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </ComboBox>
  );
}
