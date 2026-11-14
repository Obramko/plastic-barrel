import { useLingui } from '@lingui/react/macro';
import type { SwapStrategy } from '@plastic-barrel/core';
import type {
  SwapInherited,
  SwapLevel,
  SwapSettingKey,
  SwapValues,
} from '../../app/swapSettings.ts';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { useInheritedLabel } from './inheritedLabel.ts';
import { SettingLevels } from './SettingLevels.tsx';
import { bounds, useSettingTexts } from './texts.ts';

const INHERITED = 'inherited';

export interface SwapSettingsFieldsProps {
  /** Whose values these are. */
  level: SwapLevel;
  values: SwapValues;
  inherited: SwapInherited;
  onChange: <K extends SwapSettingKey>(key: K, value: SwapValues[K]) => void;
}

/**
 * How the scheduler chooses the next plate for the printers of a location, a place or one printer
 * (scheduler spec 6.3, 6.5 and 3.5). An empty field follows the level above; the line under it
 * says what applies then and where it comes from. The farm's Scheduler settings draw the strategies
 * on a timeline; here each one gets its example in words.
 */
export function SwapSettingsFields({
  level,
  values,
  inherited,
  onChange,
}: SwapSettingsFieldsProps) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const inheritedLabel = useInheritedLabel();
  const names: Record<SwapStrategy, string> = {
    step_by_step: t`Step by step`,
    cheapest_saving: t`Cheapest saving`,
    priority_only: t`Priority only`,
  };
  const meanings: Record<SwapStrategy, string> = {
    step_by_step: t`Walk down the ranked plates; each step down has to save the threshold on its own.`,
    cheapest_saving: t`Take the cheapest plate that saves at least the threshold against the top-ranked one.`,
    priority_only: t`Always print the top-ranked plate. Idle time never moves a lower priority ahead.`,
  };
  const examples: Record<SwapStrategy, string> = {
    step_by_step: t`For example, with a 2 h threshold: laser mice save 2 h of idle time against wand handles and go first; a scratching post base saves only 1 h more and waits.`,
    cheapest_saving: t`For example, with a 2 h threshold: a scratching post base saves 3 h of idle time against wand handles and goes first.`,
    priority_only: t`For example, wand handles print first even when laser mice would leave the printer idle 2 h less.`,
  };
  const strategy = values.swapStrategy ?? inherited.swapStrategy.value;
  const empty = (key: 'swapThresholdMin' | 'reservationMinSavingMin') => {
    const value = texts.minutes(inherited[key].value);
    switch (inherited[key].from) {
      case 'place':
        return t`Empty uses the place’s value: ${value}.`;
      case 'location':
        return t`Empty uses the location’s value: ${value}.`;
      case 'farm':
        return t`Empty uses the farm value: ${value}.`;
    }
  };
  const minute = { incrementLabel: t`A minute more`, decrementLabel: t`A minute less` };
  return (
    <>
      <Select
        label={t`When the top plate is not the cheapest`}
        layout="stacked"
        value={values.swapStrategy ?? INHERITED}
        onChange={(value) =>
          onChange('swapStrategy', value === INHERITED ? null : (value as SwapStrategy))
        }
        options={[
          {
            id: INHERITED,
            label: inheritedLabel(names[inherited.swapStrategy.value], inherited.swapStrategy.from),
          },
          ...(['step_by_step', 'cheapest_saving', 'priority_only'] as const).map((id) => ({
            id,
            label: names[id],
          })),
        ]}
        description={`${meanings[strategy]} ${examples[strategy]}`}
        labelAside={<SettingLevels setting="swapStrategy" editing={level} />}
      />
      {strategy !== 'priority_only' && (
        <>
          <NumberField
            label={t`Threshold, min`}
            labelAside={<SettingLevels setting="swapThresholdMin" editing={level} />}
            value={values.swapThresholdMin}
            onChange={(value: number | null) => onChange('swapThresholdMin', value)}
            placeholder={String(inherited.swapThresholdMin.value)}
            {...bounds('swapThresholdMin')}
            {...minute}
            description={`${empty('swapThresholdMin')} ${t`Idle time a lower-priority plate must save to go first. 120 min is 2 hours.`}`}
          />
          <NumberField
            label={t`Minimum saving to replace a reserved plate, min`}
            labelAside={<SettingLevels setting="reservationMinSavingMin" editing={level} />}
            value={values.reservationMinSavingMin}
            onChange={(value: number | null) => onChange('reservationMinSavingMin', value)}
            placeholder={String(inherited.reservationMinSavingMin.value)}
            {...bounds('reservationMinSavingMin')}
            {...minute}
            description={`${empty('reservationMinSavingMin')} ${t`With 15 min, a plate that would save 10 min leaves the reserved one in place. A deadline or a change in who is there skips this.`}`}
          />
        </>
      )}
    </>
  );
}

/** The fields above under one heading, for a form that holds other settings too. */
export function SwapSettingsGroup(props: SwapSettingsFieldsProps) {
  const { t } = useLingui();
  const above = {
    location: t`An empty field follows the farm.`,
    place: t`An empty field follows the place’s location, then the farm.`,
    printer: t`An empty field follows the printer’s place, then its location, then the farm.`,
  }[props.level];
  return (
    <FieldGroup legend={t`Choosing the plate`} description={above}>
      <SwapSettingsFields {...props} />
    </FieldGroup>
  );
}
