import { useLingui } from '@lingui/react/macro';
import type { OwnInherited, OwnLevel, OwnValues } from '../../app/ownSettings.ts';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { CameraAccessField } from './CameraAccessField.tsx';
import type { PRINTER_SPACE_KEYS } from './farmSettingsKeys.ts';
import { PrinterSpaceFields } from './PrinterSpaceFields.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { bounds, useSettingTexts } from './texts.ts';

/** The number settings this form holds; the bed level check and the lights have their own blocks. */
type NumberKey =
  | 'coolingMin'
  | 'offlineNotifyMin'
  | 'linkLossIdleS'
  | 'linkLossPrintingMin'
  | 'leftOnWarnMin'
  | 'preheatMin'
  | 'startMeshMin'
  | 'hostTemperatureLimitC'
  | 'mcuTemperatureLimitC'
  | 'startCost'
  | 'runoutExtraMm';

const INHERITED = 'inherited';

/** The value a model, a profile or a printer uses while its own field is empty, and where it comes from. */
export type InheritedValues = Pick<
  OwnInherited,
  | NumberKey
  | 'homeWhileHeating'
  | 'cameraBedCheck'
  | 'pausedHotNozzle'
  | 'visitNozzleHeat'
  | 'printerFileNamesUtf8'
  | 'printerPathPrefix'
  | (typeof PRINTER_SPACE_KEYS)[number]
  | 'cameraAccess'
>;

export interface OwnSettingsFieldsProps {
  /** Whose values these are. */
  level: OwnLevel;
  values: OwnValues;
  inherited: InheritedValues;
  onChange: (values: OwnValues) => void;
  /** Leaves the start cost out, where a page shows it beside the power source. */
  withoutStartCost?: boolean;
  /**
   * Leaves the pre-heat, the start mesh and homing while the bed heats out, where a page shows
   * them with the scheduler's other settings (`StartSettingsFields`).
   */
  withoutStart?: boolean;
}

/**
 * A number field of a model, a profile or a printer: empty inherits, and the placeholder and the
 * line under it say what applies then and where it comes from.
 */
function useOwnNumberField({
  level,
  values,
  inherited,
  onChange,
}: Pick<OwnSettingsFieldsProps, 'level' | 'values' | 'inherited' | 'onChange'>) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const set = (key: NumberKey, value: number | null) => onChange({ ...values, [key]: value });
  const amount = (key: NumberKey): string => {
    const value = inherited[key].value;
    if (key === 'hostTemperatureLimitC' || key === 'mcuTemperatureLimitC') return t`${value} °C`;
    if (key === 'startCost') return String(value);
    if (key === 'runoutExtraMm') return t`${value} mm`;
    if (key === 'linkLossIdleS') return texts.seconds(value);
    return texts.minutes(value);
  };
  const inheritance = (key: NumberKey) => {
    const value = amount(key);
    switch (inherited[key].from) {
      case 'profile':
        return t`Empty uses the profile’s value: ${value}.`;
      case 'model':
        return t`Empty uses the model’s value: ${value}.`;
      case 'farm':
        return t`Empty uses the farm value: ${value}.`;
    }
  };
  return (key: NumberKey, label: string, more: string, less: string, help?: string) => (
    <NumberField
      label={label}
      value={values[key]}
      onChange={(value: number | null) => set(key, value)}
      placeholder={String(inherited[key].value)}
      {...bounds(key)}
      labelAside={<SettingLevels setting={key} editing={level} />}
      incrementLabel={more}
      decrementLabel={less}
      description={help === undefined ? inheritance(key) : `${inheritance(key)} ${help}`}
    />
  );
}

/**
 * What a print start takes on a model, a profile or a printer: the bed's pre-heat, the printer's
 * own start mesh, whether it homes while the bed heats, and whether the camera looks at the bed.
 */
export function StartSettingsFields(
  props: Pick<OwnSettingsFieldsProps, 'level' | 'values' | 'inherited' | 'onChange'>,
) {
  const { t } = useLingui();
  const { level, values, inherited, onChange } = props;
  const field = useOwnNumberField(props);
  const inheritedLook = inherited.cameraBedCheck.value === 'on' ? t`on` : t`off`;
  const inheritedHoming = inherited.homeWhileHeating.value === 'on' ? t`on` : t`off`;
  const minute = [t`A minute more`, t`A minute less`] as const;
  return (
    <>
      {field('preheatMin', t`Bed pre-heat time (minutes)`, ...minute)}
      {field('startMeshMin', t`Start mesh time (minutes)`, ...minute)}
      <Select
        label={t`Home while the bed heats`}
        layout="stacked"
        value={values.homeWhileHeating ?? INHERITED}
        onChange={(value) =>
          onChange({
            ...values,
            homeWhileHeating: value === INHERITED ? null : (value as 'on' | 'off'),
          })
        }
        options={[
          {
            id: INHERITED,
            label: t`Inherited: ${inheritedHoming}`,
          },
          { id: 'on', label: t`On` },
          { id: 'off', label: t`Off` },
        ]}
        description={t`A start homes the printer (G28) while the bed heats. Turn it on only where the printer’s start G-code skips homing when the printer is homed already. If homing fails, the start ends and the printer needs a check.`}
        labelAside={<SettingLevels setting="homeWhileHeating" editing={level} />}
      />
      <Select
        label={t`Look at the bed before a print`}
        layout="stacked"
        value={values.cameraBedCheck ?? INHERITED}
        onChange={(value) =>
          onChange({
            ...values,
            cameraBedCheck: value === INHERITED ? null : (value as 'on' | 'off'),
          })
        }
        options={[
          { id: INHERITED, label: t`Inherited: ${inheritedLook}` },
          { id: 'on', label: t`On` },
          { id: 'off', label: t`Off` },
        ]}
        description={t`Before the scheduler starts a print, the AI looks at the bed through the printer’s camera. If something is on it, the print waits for a person. It works once a connection is picked for empty bed checks in the farm settings, under External services, AI. Turn it off where the camera does not see the bed well.`}
        labelAside={<SettingLevels setting="cameraBedCheck" editing={level} />}
      />
    </>
  );
}

/**
 * The settings a printer model, a printer profile or a printer may set for itself (spec 9.4b,
 * plan Tasks 1.2 and 1.3). An empty field inherits; its placeholder and the line under it say what
 * applies then and where it comes from. What each setting means is explained on the farm settings
 * page, so these stay short.
 */
export function OwnSettingsFields({
  withoutStartCost = false,
  withoutStart = false,
  ...props
}: OwnSettingsFieldsProps) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const { level, values, inherited, onChange } = props;
  const field = useOwnNumberField(props);
  const inheritedUtf8 =
    inherited.printerFileNamesUtf8.value === 'off' ? t`off, the manager transliterates` : t`on`;
  const minute = [t`A minute more`, t`A minute less`] as const;
  const second = [t`A second more`, t`A second less`] as const;
  const degree = [t`A degree more`, t`A degree less`] as const;
  const inheritedHot =
    inherited.pausedHotNozzle.value === 'off' ? texts.pausedHotOff : texts.pausedHotWarn;
  const inheritedVisitHeat = inherited.visitNozzleHeat.value === 'on' ? texts.on : texts.off;
  return (
    <>
      {field('coolingMin', texts.coolingLabel, ...minute)}
      {field('offlineNotifyMin', texts.offlineLabel, ...minute)}
      {field('linkLossIdleS', texts.linkLossIdleLabel, ...second)}
      {field('linkLossPrintingMin', texts.linkLossPrintingLabel, ...minute)}
      {field('leftOnWarnMin', texts.leftOnLabel, ...minute)}
      <Select
        label={texts.pausedHotLabel}
        layout="stacked"
        value={values.pausedHotNozzle ?? INHERITED}
        onChange={(value) =>
          onChange({
            ...values,
            pausedHotNozzle: value === INHERITED ? null : (value as 'warn' | 'off'),
          })
        }
        options={[
          {
            id: INHERITED,
            label: t`Inherited: ${inheritedHot}`,
          },
          { id: 'warn', label: texts.pausedHotWarn },
          { id: 'off', label: texts.pausedHotOff },
        ]}
        description={texts.pausedHotHelp}
        labelAside={<SettingLevels setting="pausedHotNozzle" editing={level} />}
      />
      <Select
        label={texts.visitHeatLabel}
        layout="stacked"
        value={values.visitNozzleHeat ?? INHERITED}
        onChange={(value) =>
          onChange({
            ...values,
            visitNozzleHeat: value === INHERITED ? null : (value as 'on' | 'off'),
          })
        }
        options={[
          {
            id: INHERITED,
            label: t`Inherited: ${inheritedVisitHeat}`,
          },
          { id: 'on', label: texts.on },
          { id: 'off', label: texts.off },
        ]}
        description={texts.visitHeatHelp}
        labelAside={<SettingLevels setting="visitNozzleHeat" editing={level} />}
      />
      {field(
        'runoutExtraMm',
        t`Print on after the filament runs out (mm)`,
        t`A millimetre more`,
        t`A millimetre less`,
        t`When the filament sensor sees the end, the printer prints this much more before it pauses, so the filament in the tube is used. Set the length from the sensor to the nozzle, less a margin; 0 pauses at once. The printer needs the farm’s plastic-barrel.cfg included.`,
      )}
      {!withoutStart && <StartSettingsFields {...props} />}
      <FieldGroup
        legend={t`Temperature limits`}
        description={t`A warning appears when the printer’s computer or its control board gets hotter than this.`}
      >
        {field('hostTemperatureLimitC', t`Computer (host) limit (°C)`, ...degree)}
        {field('mcuTemperatureLimitC', t`Control board (MCU) limit (°C)`, ...degree)}
      </FieldGroup>
      {!withoutStartCost &&
        field(
          'startCost',
          t`Start cost`,
          t`A unit more`,
          t`A unit less`,
          t`How much of its power source the printer takes while its bed heats; a big printer may take 2.`,
        )}
      <Select
        label={t`UTF-8 in file names`}
        layout="stacked"
        value={values.printerFileNamesUtf8 ?? INHERITED}
        onChange={(value) =>
          onChange({
            ...values,
            printerFileNamesUtf8: value === INHERITED ? null : (value as 'on' | 'off'),
          })
        }
        options={[
          { id: INHERITED, label: t`Inherited: ${inheritedUtf8}` },
          { id: 'on', label: t`On` },
          { id: 'off', label: t`Off, the manager transliterates` },
        ]}
        description={t`Some printer screens show only Latin letters. With UTF-8 off, the manager writes the paths of prints and the names of service files in them.`}
        labelAside={<SettingLevels setting="printerFileNamesUtf8" editing={level} />}
      />
      <TextField
        label={t`Path prefix`}
        value={values.printerPathPrefix ?? ''}
        onChange={(value) =>
          onChange({ ...values, printerPathPrefix: value === '' ? null : value })
        }
        placeholder={inherited.printerPathPrefix.value}
        description={t`Folders in front of every path; empty inherits.`}
      />
      <PrinterSpaceFields
        level={level}
        values={values}
        inherited={inherited}
        onChange={(changes) => onChange({ ...values, ...changes })}
      />
      <CameraAccessField
        editing={level}
        value={values.cameraAccess}
        inherited={inherited.cameraAccess}
        onChange={(value) => onChange({ ...values, cameraAccess: value })}
      />
    </>
  );
}
