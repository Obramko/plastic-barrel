import { useLingui } from '@lingui/react/macro';
import type { OwnLevel } from '../../app/ownSettings.ts';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { bounds } from './texts.ts';

/** The control settings these fields hold, all whole numbers. */
export type ControlNumberKey = 'coldPullHotC' | 'coldPullColdC' | 'manualReminderMin';

type Inherited = { value: number; from: 'farm' | 'model' | 'profile' };

export interface ColdPullFieldsProps {
  level: 'farm' | OwnLevel;
  /** The values set at this level; below the farm, null follows the level above. */
  values: Record<ControlNumberKey, number | null>;
  /** What applies while a field is empty, and where it comes from; null on the farm. */
  inherited: Record<ControlNumberKey, Inherited> | null;
  onChange: (key: ControlNumberKey, value: number | null) => void;
}

/**
 * The cold pull temperatures (printer control spec 6.5) and the reminder about a printer left in
 * manual (spec 3.4), for the farm, a model, a profile or a printer.
 */
export function ColdPullFields({ level, values, inherited, onChange }: ColdPullFieldsProps) {
  const { t } = useLingui();
  const degrees = (amount: number) => t`${amount} °C`;
  const minutes = (amount: number) => t`${amount} min`;

  const field = (key: ControlNumberKey, label: string, unit: 'degree' | 'minute', help: string) => {
    const common = {
      label,
      ...bounds(key),
      incrementLabel: unit === 'degree' ? t`A degree more` : t`A minute more`,
      decrementLabel: unit === 'degree' ? t`A degree less` : t`A minute less`,
      labelAside: <SettingLevels setting={key} editing={level} />,
    };
    const own = inherited?.[key];
    if (own === undefined) {
      return (
        <NumberField
          {...common}
          // The farm has no level above, so its value is always there.
          value={values[key] ?? 0}
          onChange={(next: number) => onChange(key, next)}
          description={help}
        />
      );
    }
    const there = unit === 'degree' ? degrees(own.value) : minutes(own.value);
    const follows =
      own.from === 'profile'
        ? t`Empty uses the profile’s value: ${there}.`
        : own.from === 'model'
          ? t`Empty uses the model’s value: ${there}.`
          : t`Empty uses the farm value: ${there}.`;
    return (
      <NumberField
        {...common}
        value={values[key]}
        onChange={(next: number | null) => onChange(key, next)}
        placeholder={String(own.value)}
        description={`${help} ${follows}`}
      />
    );
  };

  return (
    <>
      <FieldGroup legend={t({ message: 'Cold pull', context: 'a maintenance action' })}>
        {field(
          'coldPullHotC',
          t`Push through at, °C`,
          'degree',
          t`The nozzle heats to this before the filament is pushed through by hand.`,
        )}
        {field(
          'coldPullColdC',
          t`Pull out at, °C`,
          'degree',
          t`The nozzle cools to this before the filament is pulled out. These two apply only without a cold pull macro.`,
        )}
      </FieldGroup>
      {field(
        'manualReminderMin',
        t`Remind about a printer left in manual after (minutes)`,
        'minute',
        t`After someone works a printer by hand from the Control tab, the farm reminds them to switch it back to Auto if it sits this long without a job or another action. 0 turns the reminder off.`,
      )}
    </>
  );
}
