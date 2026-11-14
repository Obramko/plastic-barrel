import { CloseFilled, Reset } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import {
  BED_PROFILE,
  type BedLevelAvailability,
  type BedSettingKey,
  DEFAULT_SETTINGS,
  type MeasurementCommandProblem,
  parseMeasurementCommand,
  type Settings,
} from '@plastic-barrel/core';
import type { OwnInherited, OwnLevel, OwnValues } from '../../app/ownSettings.ts';
import { Button } from '../../ui/Button.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { TextAreaField } from '../../ui/TextAreaField.tsx';
import { SettingLevels } from './SettingLevels.tsx';
import { bounds, stepOf } from './texts.ts';

/** The bed level check's values at one level; below the farm, null inherits. */
export type BedValues = Pick<OwnValues, BedSettingKey>;
/** What applies while a value is empty, and where it comes from. */
export type BedInherited = Pick<OwnInherited, BedSettingKey>;
type Level = 'farm' | OwnLevel;

export interface BedLevelSettingsProps {
  /** Whose values these are. */
  level: Level;
  values: BedValues;
  /** The values that apply while a field is empty; null on the farm, which inherits from nothing. */
  inherited: BedInherited | null;
  /** The printer's capability for the check (bed level spec 10.1); only a printer has one. */
  availability?: BedLevelAvailability;
  onChange: <K extends BedSettingKey>(key: K, value: BedValues[K]) => void;
}

/** Everything the fields share. */
interface Shared {
  level: Level;
  values: BedValues;
  inherited: BedInherited | null;
  set: BedLevelSettingsProps['onChange'];
  /** What applies at this level: its own value, else the inherited one, else the default. */
  resolve: <K extends BedSettingKey>(key: K) => Settings[K];
  words: Words;
}

interface Words {
  /** A value of a setting in words, such as `0.50 mm` or `as the next plate`. */
  describe: (key: BedSettingKey, value: unknown, limitMm: number) => string;
  /** Millimetres with hundredths, such as `1.00 mm`. */
  hundredths: (mm: number) => string;
  /** The line under a field that inherits: where the value comes from, or what it would be. */
  inheritLine: (key: BedSettingKey, own: unknown, limitMm: number) => string;
  /** The line under an empty number: what it uses then. */
  emptyLine: (key: BedSettingKey, limitMm: number) => string;
}

function useWords(inherited: BedInherited | null): Words {
  const { t, i18n } = useLingui();
  const hundredthsFormat = new Intl.NumberFormat(i18n.locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const plainFormat = new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 2 });
  const hundredths = (mm: number) => {
    const amount = hundredthsFormat.format(mm);
    return t`${amount} mm`;
  };
  const days = (count: number) => t({ message: plural(count, { one: '# day', other: '# days' }) });
  const minutes = (count: number) =>
    t({ message: plural(count, { one: '# minute', other: '# minutes' }) });
  const degrees = (value: number) => {
    const amount = plainFormat.format(value);
    return t`${amount} °C`;
  };
  const describe: Words['describe'] = (key, value, limitMm) => {
    const number = Number(value);
    switch (key) {
      case 'bedCheck':
      case 'bedAutoMeasure':
        return value === 'on' ? t`on` : t`off`;
      case 'bedLimitMm':
        return hundredths(number);
      case 'bedQuickLimitMm': {
        if (number > 0) return hundredths(number);
        const twice = hundredths(2 * limitMm);
        return t`2 × L (${twice})`;
      }
      case 'bedIntervalDays':
        return days(number);
      case 'bedForceDays':
        return number === 0
          ? t`off`
          : t({ message: plural(number, { 1: 'every day', other: 'every # days' }) });
      case 'bedTempC':
        return number === 0 ? t`as the next plate` : degrees(number);
      case 'bedNoPlateTempC':
        return degrees(number);
      case 'bedSoakHeightMm': {
        const amount = plainFormat.format(number);
        return t`${amount} mm`;
      }
      case 'bedSoakMin':
        return minutes(number);
      case 'bedNozzleTempC':
        return number === 0 ? t`off` : degrees(number);
      case 'bedCommand':
        return String(value);
    }
  };
  const source = (key: BedSettingKey) => inherited?.[key];
  return {
    describe,
    hundredths,
    inheritLine: (key, own, limitMm) => {
      const there = source(key);
      if (there === undefined) return '';
      const value = describe(key, there.value, limitMm);
      if (own === null) {
        switch (there.from) {
          case 'profile':
            return t`Follows the profile: ${value}`;
          case 'model':
            return t`Follows the model: ${value}`;
          case 'farm':
            return t`Follows the farm: ${value}`;
        }
      }
      switch (there.from) {
        case 'profile':
          return t`The profile’s value: ${value}`;
        case 'model':
          return t`The model’s value: ${value}`;
        case 'farm':
          return t`The farm’s value: ${value}`;
      }
    },
    emptyLine: (key, limitMm) => {
      const there = source(key);
      if (there === undefined) return '';
      const value = describe(key, there.value, limitMm);
      switch (there.from) {
        case 'profile':
          return t`Empty uses the profile’s value: ${value}.`;
        case 'model':
          return t`Empty uses the model’s value: ${value}.`;
        case 'farm':
          return t`Empty uses the farm value: ${value}.`;
      }
    },
  };
}

/** What is wrong with the measurement command, with the line it is on; null when it passes. */
function useCommandProblem(): (text: string) => string | null {
  const { t } = useLingui();
  return (text) => {
    const parsed = parseMeasurementCommand(text);
    if (parsed.ok) return null;
    const line = parsed.line;
    const messages: Record<MeasurementCommandProblem, string> = {
      empty: t`Enter at least one command.`,
      too_many_lines: t`Line ${line}: at most 5 commands, one per line.`,
      line_too_long: t`Line ${line}: longer than 200 characters.`,
      not_a_named_command: t`Line ${line}: only named commands such as BED_MESH_CALIBRATE, no raw G-code.`,
      forbidden_command: t`Line ${line}: the farm never sends this command during a measurement.`,
      profile_missing: t`Line ${line}: BED_MESH_CALIBRATE needs PROFILE=${BED_PROFILE}, so Klipper keeps your own mesh profile.`,
    };
    return messages[parsed.problem];
  };
}

/** The switch of a setting that is either on or off; below the farm it may also inherit. */
function OnOffField({
  shared,
  settingKey,
  label,
  help,
  isDisabled = false,
}: {
  shared: Shared;
  settingKey: 'bedCheck' | 'bedAutoMeasure';
  label: string;
  help: string;
  isDisabled?: boolean;
}) {
  const { t } = useLingui();
  const { level, values, inherited, set, words } = shared;
  const own = values[settingKey];
  const mode = own ?? 'inherit';
  const options = [
    ...(inherited === null ? [] : [{ id: 'inherit' as const, label: t`Inherit` }]),
    { id: 'on' as const, label: t`On` },
    { id: 'off' as const, label: t`Off` },
  ];
  return (
    <SegmentedControl
      label={label}
      layout="stacked"
      isDisabled={isDisabled}
      value={mode}
      onChange={(next) => set(settingKey, next === 'inherit' ? null : next)}
      options={options}
      description={
        inherited === null ? help : words.inheritLine(settingKey, own, shared.resolve('bedLimitMm'))
      }
      labelAside={<SettingLevels setting={settingKey} editing={level} />}
    />
  );
}

/** A number with its own range; below the farm an empty field follows the inherited value. */
function NumberSetting({
  shared,
  settingKey,
  label,
  help,
  incrementLabel,
  decrementLabel,
}: {
  shared: Shared;
  settingKey:
    | 'bedLimitMm'
    | 'bedIntervalDays'
    | 'bedNoPlateTempC'
    | 'bedSoakHeightMm'
    | 'bedSoakMin';
  label: string;
  help: string;
  incrementLabel: string;
  decrementLabel: string;
}) {
  const { level, values, inherited, set, words } = shared;
  const own = values[settingKey];
  const common = {
    label,
    ...bounds(settingKey),
    ...(settingKey === 'bedLimitMm' ? { step: stepOf(settingKey) } : {}),
    incrementLabel,
    decrementLabel,
    labelAside: <SettingLevels setting={settingKey} editing={level} />,
  };
  if (inherited === null) {
    return (
      <NumberField
        {...common}
        value={own ?? DEFAULT_SETTINGS[settingKey]}
        onChange={(value: number) => set(settingKey, value)}
        description={help}
      />
    );
  }
  return (
    <NumberField
      {...common}
      value={own}
      onChange={(value: number | null) => set(settingKey, value)}
      placeholder={String(inherited[settingKey].value)}
      description={words.emptyLine(settingKey, shared.resolve('bedLimitMm'))}
    />
  );
}

/**
 * The quick limit. Unset (0) means twice the controlled limit, so an empty field reads "2 × L" and
 * says what that comes to. Below the farm an empty field inherits, and a button says "2 × L" there.
 */
function QuickLimitField({ shared }: { shared: Shared }) {
  const { t } = useLingui();
  const { level, values, inherited, set, words } = shared;
  const own = values.bedQuickLimitMm;
  const limit = shared.resolve('bedLimitMm');
  const resolved = shared.resolve('bedQuickLimitMm');
  const twice = words.describe('bedQuickLimitMm', 0, limit);
  const inheritedValue = inherited?.bedQuickLimitMm.value ?? 0;
  const source = inherited?.bedQuickLimitMm.from;
  const common = {
    label: t`Quick limit (mm)`,
    ...bounds('bedQuickLimitMm'),
    step: stepOf('bedQuickLimitMm'),
    incrementLabel: t`A hundredth of a millimetre more`,
    decrementLabel: t`A hundredth of a millimetre less`,
    labelAside: <SettingLevels setting="bedQuickLimitMm" editing={level} />,
  };
  // Zero is not typed; it is what an empty field stands for, or what the button below sets.
  const shown = own === 0 ? null : own;
  const description =
    inherited === null
      ? t`The limit for a quick mesh taken from a print. It is looser than L because a quick mesh is noisier. Empty means 2 × L.`
      : own === 0
        ? t`Set here to ${twice}.`
        : words.inheritLine('bedQuickLimitMm', own, limit);
  return (
    <div className="flex flex-col items-start gap-1">
      {inherited === null ? (
        <NumberField
          {...common}
          value={shown}
          onChange={(value: number | null) => set('bedQuickLimitMm', value ?? 0)}
          placeholder={twice}
          description={description}
        />
      ) : (
        <NumberField
          {...common}
          value={shown}
          onChange={(value: number | null) => set('bedQuickLimitMm', value)}
          placeholder={inheritedValue > 0 ? String(inheritedValue) : twice}
          description={description}
        />
      )}
      {resolved !== 0 && (
        <Button variant="quiet" onPress={() => set('bedQuickLimitMm', 0)} className="-ml-4">
          <Reset size={16} aria-hidden="true" />
          {t`Use 2 × L`}
        </Button>
      )}
      {inherited !== null && own === 0 && (
        <Button variant="quiet" onPress={() => set('bedQuickLimitMm', null)} className="-ml-4">
          <Reset size={16} aria-hidden="true" />
          {source === 'profile'
            ? t`Use the profile’s value`
            : source === 'model'
              ? t`Use the model’s value`
              : t`Use the farm’s value`}
        </Button>
      )}
    </div>
  );
}

type Mode = 'inherit' | 'zero' | 'number';

/**
 * A setting that is either a special state stored as 0 (off, as the next plate) or a number: a
 * choice, and the number when it is one. Below the farm the choice may also inherit.
 */
function ZeroOrNumberField({
  shared,
  settingKey,
  label,
  zeroLabel,
  numberLabel,
  numberFieldLabel,
  seed,
  help,
  incrementLabel,
  decrementLabel,
}: {
  shared: Shared;
  settingKey: 'bedTempC' | 'bedForceDays' | 'bedNozzleTempC';
  label: string;
  zeroLabel: string;
  numberLabel: string;
  numberFieldLabel: string;
  /** The number a person starts from when they pick the number. */
  seed: number;
  help: string;
  incrementLabel: string;
  decrementLabel: string;
}) {
  const { t } = useLingui();
  const { level, values, inherited, set, words } = shared;
  const own = values[settingKey];
  const mode: Mode = own === null ? 'inherit' : own === 0 ? 'zero' : 'number';
  const inheritedValue = inherited?.[settingKey].value ?? 0;
  function choose(next: Mode) {
    if (next === 'inherit') set(settingKey, null);
    else if (next === 'zero') set(settingKey, 0);
    else set(settingKey, inheritedValue > 0 ? inheritedValue : seed);
  }
  const options = [
    ...(inherited === null ? [] : [{ id: 'inherit' as const, label: t`Inherit` }]),
    { id: 'zero' as const, label: zeroLabel },
    { id: 'number' as const, label: numberLabel },
  ];
  return (
    <div className="flex flex-col gap-3">
      <SegmentedControl
        label={label}
        layout="stacked"
        value={mode}
        onChange={choose}
        options={options}
        description={
          inherited === null
            ? help
            : words.inheritLine(settingKey, own, shared.resolve('bedLimitMm'))
        }
        labelAside={<SettingLevels setting={settingKey} editing={level} />}
      />
      {mode === 'number' && own !== null && (
        <NumberField
          label={numberFieldLabel}
          value={own}
          onChange={(value: number) => set(settingKey, value)}
          {...bounds(settingKey)}
          minValue={1}
          incrementLabel={incrementLabel}
          decrementLabel={decrementLabel}
        />
      )}
    </div>
  );
}

/** The commands of a controlled measurement, checked as they are typed. */
function CommandField({ shared }: { shared: Shared }) {
  const { t } = useLingui();
  const { level, values, inherited, set } = shared;
  const problemOf = useCommandProblem();
  const text = values.bedCommand ?? '';
  // Below the farm an empty field follows the inherited command; on the farm there must be one.
  const problem = text.trim() === '' && inherited !== null ? null : problemOf(text);
  const source = inherited?.bedCommand.from;
  // Full width where a dialog lays the group out in two columns; nothing changes in one column.
  return (
    <div className="desk:col-span-2">
      <TextAreaField
        label={t`Measurement command`}
        value={text}
        onChange={(next) =>
          set('bedCommand', next.trim() === '' && inherited !== null ? null : next)
        }
        rows={3}
        problem={problem}
        {...(inherited === null ? {} : { placeholder: inherited.bedCommand.value })}
        labelAside={<SettingLevels setting="bedCommand" editing={level} />}
        description={
          inherited === null
            ? t`One command per line, at most 5, such as BED_MESH_CALIBRATE PROFILE=${BED_PROFILE}. Only named commands with parameters, no raw G-code.`
            : source === 'profile'
              ? t`Empty uses the profile’s command.`
              : source === 'model'
                ? t`Empty uses the model’s command.`
                : t`Empty uses the farm command.`
        }
      />
    </div>
  );
}

/** Why a printer cannot take part in the check (bed level spec 10.1), or null when it can. */
function useUnavailableReason(availability: BedLevelAvailability): string | null {
  const { t } = useLingui();
  if (availability === 'no_probe') return t`No bed probe`;
  if (availability === 'no_bed_mesh') return t`No bed mesh section in the printer configuration`;
  return null;
}

/**
 * The settings of the bed level check at one level: the farm, a printer model, a profile or a printer (bed
 * level spec 7.3). The group opens with the check's own switch and shows the rest only while the
 * check is on there (7.4). Below the farm an empty field or the "Inherit" choice follows the level
 * above, and the line under it says which value that is. A printer without a probe or a `bed_mesh`
 * section shows why, and its two switches stay as they are (10.1).
 */
export function BedLevelSettings({
  level,
  values,
  inherited,
  availability = 'unknown',
  onChange,
}: BedLevelSettingsProps) {
  const { t } = useLingui();
  const words = useWords(inherited);
  const unavailable = useUnavailableReason(availability);
  const resolve: Shared['resolve'] = (key) =>
    (values[key] ?? inherited?.[key].value ?? DEFAULT_SETTINGS[key]) as Settings[typeof key];
  const shared: Shared = { level, values, inherited, set: onChange, resolve, words };
  const checkOn = resolve('bedCheck') === 'on';
  return (
    <FieldGroup
      legend={t`Bed level`}
      description={t`Reads how flat each bed is, keeps the history and warns when a bed drifts out of level.`}
    >
      {unavailable !== null && (
        <div role="status" className="desk:col-span-2">
          <StatusMark icon={CloseFilled} label={unavailable} tone="text-err" truncate={false} />
        </div>
      )}
      <OnOffField
        shared={shared}
        settingKey="bedCheck"
        label={t`Bed level check`}
        help={t`Off by default. While it is off, no meshes are read, no history is kept and no warnings are raised. The settings below apply only while it is on.`}
        isDisabled={unavailable !== null}
      />
      {checkOn && (
        <>
          <OnOffField
            shared={shared}
            settingKey="bedAutoMeasure"
            label={t`Automatic controlled measurement`}
            help={t`Lets the farm measure a bed by itself when one is due. Off by default even with the check on, so you can allow it for one model or one printer at a time.`}
            isDisabled={unavailable !== null}
          />
          <NumberSetting
            shared={shared}
            settingKey="bedLimitMm"
            label={t`Controlled limit L (mm)`}
            help={t`The largest deviation of the bed that a controlled measurement allows. With 0.5, a bed that deviates by 0.67 mm raises a warning.`}
            incrementLabel={t`A hundredth of a millimetre more`}
            decrementLabel={t`A hundredth of a millimetre less`}
          />
          <QuickLimitField shared={shared} />
          <NumberSetting
            shared={shared}
            settingKey="bedIntervalDays"
            label={t`Measurement interval (days)`}
            help={t`How long a measurement stays current before the next controlled one is due.`}
            incrementLabel={t`A day more`}
            decrementLabel={t`A day less`}
          />
          <ZeroOrNumberField
            shared={shared}
            settingKey="bedForceDays"
            label={t`Forced measurement`}
            zeroLabel={t`Off`}
            numberLabel={t`Every`}
            numberFieldLabel={t`Forced every (days)`}
            seed={30}
            help={t`A measurement goes ahead of the next plate once the last one is older than this, even if that delays the plate. It still needs every safety condition.`}
            incrementLabel={t`A day more`}
            decrementLabel={t`A day less`}
          />
          <ZeroOrNumberField
            shared={shared}
            settingKey="bedTempC"
            label={t`Measurement temperature`}
            zeroLabel={t`As the next plate`}
            numberLabel={t`Fixed`}
            numberFieldLabel={t`Fixed temperature (°C)`}
            seed={60}
            help={t`The bed temperature of a controlled measurement. As the next plate measures at the temperature of the plate that prints next, such as 80 °C for a PETG plate.`}
            incrementLabel={t`A degree more`}
            decrementLabel={t`A degree less`}
          />
          <NumberSetting
            shared={shared}
            settingKey="bedNoPlateTempC"
            label={t`Temperature without a plate (°C)`}
            help={t`The bed temperature when no plate is queued for the printer.`}
            incrementLabel={t`A degree more`}
            decrementLabel={t`A degree less`}
          />
          <NumberSetting
            shared={shared}
            settingKey="bedSoakHeightMm"
            label={t`Soak height (mm)`}
            help={t`The height the head waits at over the centre of the bed while it soaks. A probe in the head warms as it does when printing.`}
            incrementLabel={t`A millimetre higher`}
            decrementLabel={t`A millimetre lower`}
          />
          <NumberSetting
            shared={shared}
            settingKey="bedSoakMin"
            label={t`Soak time (minutes)`}
            help={t`How long the bed stays at its temperature before it is probed. 0 probes as soon as it is hot. A bed that has not settled bends while it is probed.`}
            incrementLabel={t`A minute more`}
            decrementLabel={t`A minute less`}
          />
          <ZeroOrNumberField
            shared={shared}
            settingKey="bedNozzleTempC"
            label={t`Nozzle temperature while measuring`}
            zeroLabel={t`Off`}
            numberLabel={t`Heated`}
            numberFieldLabel={t`Nozzle temperature (°C)`}
            seed={150}
            help={t`Off leaves the nozzle cold. Some printers probe with a hot nozzle, such as one with a nozzle-contact sensor.`}
            incrementLabel={t`A degree more`}
            decrementLabel={t`A degree less`}
          />
          <CommandField shared={shared} />
        </>
      )}
    </FieldGroup>
  );
}
