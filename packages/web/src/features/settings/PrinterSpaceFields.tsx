import { useLingui } from '@lingui/react/macro';
import type { OnOff } from '@plastic-barrel/core';
import type { OwnInherited, OwnLevel } from '../../app/ownSettings.ts';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { bounds } from './texts.ts';

/** The settings that keep space free on printers (M2b spec 3.4). */
export const PRINTER_SPACE_KEYS = [
  'printerKeepFreeMiB',
  'printerKeepFreePct',
  'printerDeleteOthersFiles',
] as const;
type SpaceKey = (typeof PRINTER_SPACE_KEYS)[number];

/** A level's own values; null inherits. The farm's are never null. */
export interface PrinterSpaceValues {
  printerKeepFreeMiB: number | null;
  printerKeepFreePct: number | null;
  printerDeleteOthersFiles: OnOff | null;
}

export interface PrinterSpaceFieldsProps {
  level: 'farm' | OwnLevel;
  values: PrinterSpaceValues;
  /** What applies while a field is empty; null on the farm, which inherits from nobody. */
  inherited: Pick<OwnInherited, SpaceKey> | null;
  onChange: (changes: Partial<PrinterSpaceValues>) => void;
}

const INHERITED = 'inherited';

/**
 * How much space the manager keeps free on a printer by deleting old files, and whether it may
 * delete files it did not put there: on the farm's Files page and among the own settings of a
 * model, a profile and a printer.
 */
export function PrinterSpaceFields({
  level,
  values,
  inherited,
  onChange,
}: PrinterSpaceFieldsProps) {
  const { t } = useLingui();
  const shown = {
    printerKeepFreeMiB: (value: number) => t`${value} MiB`,
    printerKeepFreePct: (value: number) => t`${value} %`,
  };
  const inheritance = (key: 'printerKeepFreeMiB' | 'printerKeepFreePct'): string | undefined => {
    if (inherited === null) return undefined;
    const value = shown[key](inherited[key].value);
    switch (inherited[key].from) {
      case 'profile':
        return t`Empty uses the profile’s value: ${value}.`;
      case 'model':
        return t`Empty uses the model’s value: ${value}.`;
      default:
        return t`Empty uses the farm value: ${value}.`;
    }
  };
  const number = (
    key: 'printerKeepFreeMiB' | 'printerKeepFreePct',
    label: string,
    more: string,
    less: string,
  ) => {
    const description = inheritance(key);
    return (
      <NumberField
        label={label}
        value={values[key]}
        onChange={(value: number | null) => {
          // The farm has no level above it, so its field is never left empty.
          if (value === null && level === 'farm') return;
          onChange({ [key]: value });
        }}
        {...(inherited === null ? {} : { placeholder: String(inherited[key].value) })}
        {...bounds(key)}
        labelAside={<SettingLevels setting={key} editing={level} />}
        incrementLabel={more}
        decrementLabel={less}
        {...(description === undefined ? {} : { description })}
      />
    );
  };
  const othersHelp = t`That is a person’s file, one taken over from the printer and one that changed after the manager sent it. Otherwise only files the manager sent are deleted.`;
  return (
    <FieldGroup
      legend={t`Keep space free on printers`}
      description={t`The manager deletes old files from a printer, the oldest first, so that this much space stays free: before it sends a file and every 10 minutes. It never deletes a file that is printing or about to print, a queued plate’s file, a service file or a file used in the last 24 hours. Each deleted file goes to the printer’s log. With 0 and 0 nothing is deleted; the larger of the two counts.`}
    >
      {number(
        'printerKeepFreeMiB',
        t`Free space on each printer (MiB)`,
        t`One MiB more`,
        t`One MiB less`,
      )}
      {number(
        'printerKeepFreePct',
        t`Free space on each printer (% of its storage)`,
        t`A percent more`,
        t`A percent less`,
      )}
      {inherited === null ? (
        <div className="flex flex-col gap-1">
          <Checkbox
            isSelected={values.printerDeleteOthersFiles === 'on'}
            onChange={(on) => onChange({ printerDeleteOthersFiles: on ? 'on' : 'off' })}
          >
            {t`Also delete files the manager did not put there`}
          </Checkbox>
          <p className="m-0 max-w-prose text-meta text-muted">{othersHelp}</p>
        </div>
      ) : (
        <Select
          label={t`Also delete files the manager did not put there`}
          layout="stacked"
          value={values.printerDeleteOthersFiles ?? INHERITED}
          onChange={(value) =>
            onChange({
              printerDeleteOthersFiles: value === INHERITED ? null : (value as OnOff),
            })
          }
          options={[
            {
              id: INHERITED,
              label:
                inherited.printerDeleteOthersFiles.value === 'on'
                  ? t`Inherited: yes`
                  : t`Inherited: no`,
            },
            { id: 'on', label: t`Yes` },
            { id: 'off', label: t`No` },
          ]}
          description={othersHelp}
          labelAside={<SettingLevels setting="printerDeleteOthersFiles" editing={level} />}
        />
      )}
    </FieldGroup>
  );
}
