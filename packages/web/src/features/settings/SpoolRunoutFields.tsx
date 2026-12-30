import { useLingui } from '@lingui/react/macro';
import type { SpoolRunoutAway, SpoolRunoutNotice } from '@plastic-barrel/core';
import { type ChoiceCard, ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { SettingLevels } from './SettingLevels.tsx';

/** The two settings by name; null follows the level above. */
export interface SpoolRunoutValues {
  spoolRunoutNotice: SpoolRunoutNotice | null;
  spoolRunoutAway: SpoolRunoutAway | null;
}

export interface SpoolRunoutFieldsProps {
  /** The level whose values these are. */
  editing: 'farm' | 'location' | 'user';
  values: SpoolRunoutValues;
  /** The farm's values, for a level that may follow them; null on the farm. */
  farm: { spoolRunoutNotice: SpoolRunoutNotice; spoolRunoutAway: SpoolRunoutAway } | null;
  onNotice: (value: SpoolRunoutNotice | null) => void;
  onAway: (value: SpoolRunoutAway | null) => void;
}

/**
 * How people hear of a spool that will likely run out before its print ends (spool runout warning
 * design): in the message about the next visit, and when nobody will be there. A location may
 * follow the farm, a person their location and the farm.
 */
export function SpoolRunoutFields({
  editing,
  values,
  farm,
  onNotice,
  onAway,
}: SpoolRunoutFieldsProps) {
  const { t, i18n } = useLingui();
  const notices: ChoiceCard<SpoolRunoutNotice>[] = [
    {
      id: 'visit',
      label: t`Plan a visit for it`,
      description: t`“Visit around 14:20: Luna (1 printer)”, also when no plate waits.`,
    },
    {
      id: 'line',
      label: t`Name it with the plates`,
      description: t`The visit stays at the time of the plates, and a line says “The spool runs out before that: Luna around 14:20”.`,
    },
  ];
  const aways: ChoiceCard<SpoolRunoutAway>[] = [
    {
      id: 'farewell',
      label: t`Quietly, in the farewell`,
      description: t`The evening message says which printer will wait for a spool and until when.`,
    },
    {
      id: 'at_once',
      label: t`At once, with a sound`,
      description: t`“Luna: change the spool now” goes to those who are there, when the printer would wait longer than “Runout advice for idle printers up to” in the scheduler settings.`,
    },
  ];
  function inherit(farmLabel: string | undefined): ChoiceCard<'inherit'>[] {
    if (farmLabel === undefined) return [];
    const label = farmLabel.charAt(0).toLocaleLowerCase(i18n.locale) + farmLabel.slice(1);
    return [
      editing === 'user'
        ? {
            id: 'inherit',
            label: t`As in the location`,
            description: t`Farm: ${label}. A location may have its own.`,
          }
        : { id: 'inherit', label: t`As on the farm`, description: t`There now: ${label}.` },
    ];
  }
  return (
    <>
      <ChoiceCards<SpoolRunoutNotice | 'inherit'>
        label={t`A spool that will run out before its print ends`}
        labelAside={<SettingLevels setting="spoolRunoutNotice" editing={editing} />}
        description={t`How the message about the next visit tells of it. The phone rings only once the print has stopped.`}
        value={values.spoolRunoutNotice ?? 'inherit'}
        onChange={(next) => onNotice(next === 'inherit' ? null : next)}
        options={[
          ...inherit(notices.find(({ id }) => id === farm?.spoolRunoutNotice)?.label),
          ...notices,
        ]}
      />
      <ChoiceCards<SpoolRunoutAway | 'inherit'>
        label={t`A spool that will run out when nobody is there`}
        labelAside={<SettingLevels setting="spoolRunoutAway" editing={editing} />}
        description={t`How people hear of it before they leave.`}
        value={values.spoolRunoutAway ?? 'inherit'}
        onChange={(next) => onAway(next === 'inherit' ? null : next)}
        options={[
          ...inherit(aways.find(({ id }) => id === farm?.spoolRunoutAway)?.label),
          ...aways,
        ]}
      />
    </>
  );
}
