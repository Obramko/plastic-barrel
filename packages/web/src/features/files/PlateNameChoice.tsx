import { useLingui } from '@lingui/react/macro';
import {
  type NamePart,
  type NameProduct,
  type PlateNameKind,
  plateNameDetails,
  plateNameProposals,
} from '@plastic-barrel/core';
import { type ReactNode, useState } from 'react';
import { useSettings } from '../../app/settings.ts';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { TextField } from '../../ui/TextField.tsx';

/** The printer details a plate name may carry, as the plate's profile and file give them. */
export interface PrinterFacts {
  model: string;
  profile: string;
  nozzleDiameters: readonly number[];
  nozzleType: string | null;
  /** The filament types of the slots. */
  materials: readonly string[];
}

export const DETAILS = ['model', 'profile', 'nozzle', 'nozzleType', 'filament'] as const;
export type Detail = (typeof DETAILS)[number];
type Ticks = Record<Detail, boolean>;

const OWN = 'own';
const FILE = 'file';
const CURRENT = 'current';

function useNozzleTypeName(): (type: string | null) => string {
  const { t } = useLingui();
  return (type) => {
    if (type === null) return '';
    const known: Record<string, string> = {
      brass: t`Brass`,
      hardened_steel: t`Hardened steel`,
      stainless_steel: t`Stainless steel`,
    };
    return known[type] ?? type.replaceAll('_', ' ');
  };
}

const uniqueJoined = <T,>(values: readonly T[]) => [...new Set(values)].join(' + ');

/** Each detail of a plate name as it reads for these facts. */
export function useDetailValues(): (facts: PrinterFacts) => Record<Detail, string> {
  const nozzleTypeName = useNozzleTypeName();
  return (facts) => ({
    model: facts.model,
    profile: facts.profile,
    nozzle: uniqueJoined(facts.nozzleDiameters),
    nozzleType: nozzleTypeName(facts.nozzleType),
    filament: uniqueJoined(facts.materials),
  });
}

export interface PlateNamePick {
  name: string;
  options: Array<{ id: string; label: string; description: string }>;
  chosen: string;
  choose: (id: string) => void;
  own: string;
  setOwn: (name: string) => void;
  ticks: Ticks;
  setTick: (detail: Detail, on: boolean) => void;
  values: Record<Detail, string>;
}

/**
 * The names a plate may take (F86, decisions 10 and 11): what it gives, with the printer details
 * the farm ticks, the file's name and a name of one's own. `current` puts a plate's name first.
 */
export function usePlateName(input: {
  parts: NamePart[];
  products: NameProduct[];
  fileName: string;
  fileLabel?: string;
  current?: string;
  facts: PrinterFacts;
}): PlateNamePick {
  const { t } = useLingui();
  const { parts, products, fileName, fileLabel, current, facts } = input;
  const detailValues = useDetailValues();
  const settings = useSettings().data?.effective;
  const [changed, setChanged] = useState<Partial<Ticks>>({});
  const [picked, setPicked] = useState<string | null>(null);
  const [own, setOwn] = useState('');
  const ticks: Ticks = {
    model: changed.model ?? settings?.plateNameModel === 'on',
    profile: changed.profile ?? settings?.plateNameProfile === 'on',
    nozzle: changed.nozzle ?? settings?.plateNameNozzle === 'on',
    nozzleType: changed.nozzleType ?? settings?.plateNameNozzleType === 'on',
    filament: changed.filament ?? settings?.plateNameFilament === 'on',
  };
  const values = detailValues(facts);
  const details = DETAILS.filter((detail) => ticks[detail]).map((detail) => values[detail]);
  const kinds: Record<PlateNameKind, string> = {
    kit: t`product and kit`,
    product_parts: t`product and parts`,
    products: t`products`,
    parts: t`parts only`,
  };
  const proposals = plateNameProposals(parts, products, t`kit`).map(({ kind, name }) => ({
    id: kind as string,
    label: plateNameDetails(name, details),
    description: kinds[kind],
  }));
  const options = [
    ...(current === undefined
      ? []
      : [{ id: CURRENT, label: current, description: t`current name` }]),
    ...proposals,
    ...(fileName === ''
      ? []
      : [{ id: FILE, label: fileName, description: fileLabel ?? t`from the file name` }]),
    { id: OWN, label: t`My own name`, description: '' },
  ];
  const chosen = options.some((option) => option.id === picked)
    ? (picked ?? OWN)
    : (options[0]?.id ?? OWN);
  const name = chosen === OWN ? own : (options.find((o) => o.id === chosen)?.label ?? '');
  return {
    name,
    options,
    chosen,
    choose: setPicked,
    own,
    setOwn,
    ticks,
    setTick: (detail, on) => setChanged((before) => ({ ...before, [detail]: on })),
    values,
  };
}

/** The picked name, with what a plate name may carry under it. */
export function PlateNameChoice({
  pick,
  label,
  warning,
}: {
  pick: PlateNamePick;
  label: string;
  /** Said about the chosen name, such as that it is taken. */
  warning?: ReactNode;
}) {
  const { t } = useLingui();
  const { values, ticks } = pick;
  const nozzle = values.nozzle;
  const bare: Record<Detail, string> = {
    model: t`Printer model`,
    profile: t`Printer profile`,
    nozzle: t`Nozzle diameter`,
    nozzleType: t`Nozzle type`,
    filament: t`Filament type`,
  };
  const texts: Record<Detail, string> = {
    model: t`Printer model: ${values.model}`,
    profile: t`Printer profile: ${values.profile}`,
    nozzle: t`Nozzle diameter: ${nozzle} mm`,
    nozzleType: t`Nozzle type: ${values.nozzleType}`,
    filament: t`Filament type: ${values.filament}`,
  };
  return (
    <div className="flex flex-col gap-3">
      <ChoiceCards
        label={label}
        options={pick.options.map(({ description, ...option }) =>
          description === '' ? option : { ...option, description },
        )}
        value={pick.chosen}
        onChange={pick.choose}
      />
      {warning}
      {pick.chosen === OWN && (
        <TextField
          label={t`Name of the new plate`}
          value={pick.own}
          onChange={pick.setOwn}
          isRequired
        />
      )}
      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className="p-0 font-semibold">{t`Add to the name`}</legend>
        <div className="grid desk:grid-cols-[repeat(auto-fill,minmax(17.5rem,1fr))]">
          {DETAILS.map((detail) => (
            <Checkbox
              key={detail}
              isSelected={ticks[detail] && values[detail] !== ''}
              isDisabled={values[detail] === ''}
              onChange={(on) => pick.setTick(detail, on)}
            >
              {values[detail] === '' ? bare[detail] : texts[detail]}
            </Checkbox>
          ))}
        </div>
        <p className="m-0 text-meta text-muted">
          {t`Ticked as in the farm settings; a change here is for this plate only.`}
        </p>
      </fieldset>
    </div>
  );
}
