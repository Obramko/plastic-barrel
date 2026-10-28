import { useLingui } from '@lingui/react/macro';
import type { OwnSettingKey, OwnValues } from '../../app/ownSettings.ts';
import { NumberField } from '../../ui/NumberField.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { bounds, useSettingTexts } from './texts.ts';

/** The value a model or a printer uses while its own field is empty, and where it comes from. */
export type InheritedValues = Record<OwnSettingKey, { value: number; from: 'farm' | 'model' }>;

export interface OwnSettingsFieldsProps {
  /** Whose values these are. */
  level: 'model' | 'printer';
  values: OwnValues;
  inherited: InheritedValues;
  onChange: (values: OwnValues) => void;
}

/**
 * The settings a printer model or a printer may set for itself (spec 9.4b). An empty field inherits;
 * its placeholder and the line under it say what applies then and where it comes from. What each
 * setting means is explained on the farm settings page, so these stay short.
 */
export function OwnSettingsFields({ level, values, inherited, onChange }: OwnSettingsFieldsProps) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const set = (key: OwnSettingKey, value: number | null) => onChange({ ...values, [key]: value });
  const inheritance = (key: OwnSettingKey) => {
    const minutes = texts.minutes(inherited[key].value);
    return inherited[key].from === 'model'
      ? t`Empty uses the model’s value: ${minutes}.`
      : t`Empty uses the farm value: ${minutes}.`;
  };
  return (
    <>
      <NumberField
        label={texts.coolingLabel}
        value={values.coolingMin}
        onChange={(value: number | null) => set('coolingMin', value)}
        placeholder={String(inherited.coolingMin.value)}
        {...bounds('coolingMin')}
        labelAside={<SettingLevels setting="coolingMin" editing={level} />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={inheritance('coolingMin')}
      />
      <NumberField
        label={texts.offlineLabel}
        value={values.offlineNotifyMin}
        onChange={(value: number | null) => set('offlineNotifyMin', value)}
        placeholder={String(inherited.offlineNotifyMin.value)}
        {...bounds('offlineNotifyMin')}
        labelAside={<SettingLevels setting="offlineNotifyMin" editing={level} />}
        incrementLabel={t`A minute more`}
        decrementLabel={t`A minute less`}
        description={inheritance('offlineNotifyMin')}
      />
    </>
  );
}
