import { useLingui } from '@lingui/react/macro';
import { DEFAULT_SETTINGS } from '@plastic-barrel/core';
import type { OwnLevel } from '../../app/ownSettings.ts';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { bounds, stepOf } from './texts.ts';

export interface ScrewToleranceFieldProps {
  level: 'farm' | OwnLevel;
  /** The value set at this level; below the farm, null follows the level above. */
  value: number | null;
  /** What applies while the field is empty, and where it comes from; null on the farm. */
  inherited: { value: number; from: 'farm' | 'model' | 'profile' } | null;
  onChange: (value: number | null) => void;
}

/**
 * How close a bed screw must be to the base screw to count as level (bed screws 5.1, 7.6), under the
 * bed level settings of the farm, a model, a profile or a printer.
 */
export function ScrewToleranceField({
  level,
  value,
  inherited,
  onChange,
}: ScrewToleranceFieldProps) {
  const { t, i18n } = useLingui();
  const mm = (amount: number) =>
    t`${i18n.number(amount, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} mm`;
  const help = t`A screw closer than this to the base screw counts as level. 0.05 mm is about 6 minutes of a turn on an M3 screw.`;
  const common = {
    label: t`Screw tolerance, mm`,
    ...bounds('screwsToleranceMm'),
    step: stepOf('screwsToleranceMm'),
    incrementLabel: t`A hundredth of a millimetre more`,
    decrementLabel: t`A hundredth of a millimetre less`,
    labelAside: <SettingLevels setting="screwsToleranceMm" editing={level} />,
  };
  let follows = '';
  if (inherited !== null) {
    const there = mm(inherited.value);
    follows =
      inherited.from === 'profile'
        ? t`Empty uses the profile’s value: ${there}.`
        : inherited.from === 'model'
          ? t`Empty uses the model’s value: ${there}.`
          : t`Empty uses the farm value: ${there}.`;
  }
  return (
    <FieldGroup legend={t({ message: 'Bed screws', context: 'a maintenance action' })}>
      {inherited === null ? (
        <NumberField
          {...common}
          value={value ?? DEFAULT_SETTINGS.screwsToleranceMm}
          onChange={(next: number) => onChange(next)}
          description={help}
        />
      ) : (
        <NumberField
          {...common}
          value={value}
          onChange={(next: number | null) => onChange(next)}
          placeholder={String(inherited.value)}
          description={`${help} ${follows}`}
        />
      )}
    </FieldGroup>
  );
}
