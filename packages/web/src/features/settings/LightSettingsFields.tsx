import { Reset } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { LIGHT_CONTROLS, type LightControl } from '@plastic-barrel/core';
import { type ReactNode, useId } from 'react';
import { Radio, RadioGroup } from 'react-aria-components';
import type { LightSettingKey, OwnInherited, OwnLevel, OwnValues } from '../../app/ownSettings.ts';
import { Button } from '../../ui/Button.tsx';
import { FieldLabel } from '../../ui/FieldLabel.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Select, type SelectOption } from '../../ui/Select.tsx';
import { COLOURS, colourOfHex, useColourNames } from '../printer/lightColours.ts';
import { useControlTexts } from './lightTexts.ts';
import { SettingLevels } from './SettingLevels.tsx';
import { bounds, useSettingTexts } from './texts.ts';

/** The camera light values at one level; below the farm, null inherits. */
export type LightValues = Pick<OwnValues, LightSettingKey>;
/** What applies while a value is empty, and where it comes from. */
export type LightInherited = Pick<OwnInherited, LightSettingKey>;
type Level = 'farm' | OwnLevel;

/** The choice of a drop-down that leaves the value to the level above. */
const FOLLOW = 'follow';

/** The idle limits a person can pick, in minutes; 0 is never. */
const IDLE_CHOICES = [1, 5, 15, 30, 60, 0] as const;

/** The idle limits to offer, with a stored one the list lacks (set through the API) in its place. */
export function idleChoices(current: number): number[] {
  const known: number[] = [...IDLE_CHOICES];
  return known.includes(current) ? known : [...known.slice(0, -1), current, 0].sort(byIdle);
}

/** Minutes ascending with never (0) last. */
function byIdle(a: number, b: number): number {
  return (a === 0 ? Number.POSITIVE_INFINITY : a) - (b === 0 ? Number.POSITIVE_INFINITY : b);
}

/** Idle limits as the screens word them: "5 minutes", or "Never". */
export function useIdleWords() {
  const { t } = useLingui();
  const texts = useSettingTexts();
  return {
    word: (minutes: number) => (minutes === 0 ? t`Never` : texts.minutes(minutes)),
    options: (current: number): SelectOption[] =>
      idleChoices(current).map((minutes) => ({
        id: String(minutes),
        label: minutes === 0 ? t`Never` : texts.minutes(minutes),
      })),
  };
}

/** The three values of who controls the light, one line each, as radio buttons (camera light spec, section 6). */
export function ControlChoice({
  value,
  onChange,
  label,
  aside,
  description,
}: {
  /** The value chosen; null when the field follows the level above, so no radio is on. */
  value: LightControl | null;
  onChange: (value: LightControl) => void;
  label: string;
  aside?: ReactNode;
  description?: string | undefined;
}) {
  const { t } = useLingui();
  const texts = useControlTexts();
  return (
    <RadioGroup
      value={value}
      onChange={(next) => onChange(next as LightControl)}
      className="flex flex-col gap-1.5"
    >
      <FieldLabel aside={aside}>{label}</FieldLabel>
      {description !== undefined && (
        <p className="m-0 max-w-prose text-meta text-muted">{description}</p>
      )}
      <div className="flex flex-col">
        {LIGHT_CONTROLS.map((control) => (
          <ControlRadio
            key={control}
            control={control}
            name={texts[control].name}
            line={texts[control].line}
            isDefault={control === 'manager'}
            defaultLabel={t`Default`}
          />
        ))}
      </div>
    </RadioGroup>
  );
}

function ControlRadio({
  control,
  name,
  line,
  isDefault,
  defaultLabel,
}: {
  control: LightControl;
  name: string;
  line: string;
  isDefault: boolean;
  defaultLabel: string;
}) {
  const nameId = useId();
  const badgeId = useId();
  const lineId = useId();
  return (
    <Radio
      value={control}
      aria-labelledby={isDefault ? `${nameId} ${badgeId}` : nameId}
      aria-describedby={lineId}
      className="group flex min-h-11 cursor-pointer items-start gap-3 py-3 outline-none"
    >
      <span
        aria-hidden="true"
        className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-control-edge group-data-[selected]:border-brass group-data-[focus-visible]:outline-2 group-data-[focus-visible]:outline-offset-2 group-data-[focus-visible]:outline-brass-hi"
      >
        <span className="hidden size-2.5 rounded-full bg-brass group-data-[selected]:block" />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span id={nameId} className="font-semibold text-text">
            {name}
          </span>
          {isDefault && (
            <span id={badgeId} className="text-meta text-muted">
              {defaultLabel}
            </span>
          )}
        </span>
        <span id={lineId} className="text-meta text-muted">
          {line}
        </span>
      </span>
    </Radio>
  );
}

export interface LightSettingsFieldsProps {
  /** Whose values these are. */
  level: Level;
  values: LightValues;
  /** The values that apply while a field is empty; null on the farm, which inherits from nothing. */
  inherited: LightInherited | null;
  onChange: <K extends LightSettingKey>(key: K, value: LightValues[K]) => void;
}

/**
 * The camera light's settings at the farm, a model, a profile or a printer (camera light spec,
 * section 7): whether looking turns the light on, how long a viewer may sit idle, the delay and
 * grace, who controls the light, and its brightness and colour. Below the farm an empty value
 * follows the level above, and the line under each field says what that is.
 */
export function LightSettingsFields({
  level,
  values,
  inherited,
  onChange,
}: LightSettingsFieldsProps) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const controls = useControlTexts();
  const colourNames = useColourNames();
  const idle = useIdleWords();

  /** The level a value comes from, in words. */
  const from = (key: LightSettingKey) => inherited?.[key].from;
  const followLine = (key: LightSettingKey, own: unknown, value: string): string | undefined => {
    switch (from(key)) {
      case undefined:
        return undefined;
      case 'profile':
        return own === null ? t`Follows the profile: ${value}` : t`The profile’s value: ${value}`;
      case 'model':
        return own === null ? t`Follows the model: ${value}` : t`The model’s value: ${value}`;
      case 'farm':
        return own === null ? t`Follows the farm: ${value}` : t`The farm’s value: ${value}`;
    }
  };
  const emptyLine = (key: LightSettingKey, value: string): string | undefined => {
    switch (from(key)) {
      case undefined:
        return undefined;
      case 'profile':
        return t`Empty uses the profile’s value: ${value}.`;
      case 'model':
        return t`Empty uses the model’s value: ${value}.`;
      case 'farm':
        return t`Empty uses the farm value: ${value}.`;
    }
  };
  const resetLabel = (key: LightSettingKey) =>
    from(key) === 'profile'
      ? t`Use the profile’s value`
      : from(key) === 'model'
        ? t`Use the model’s value`
        : t`Use the farm’s value`;
  const reset = (key: LightSettingKey) =>
    inherited !== null &&
    values[key] !== null && (
      <Button
        variant="quiet"
        onPress={() => onChange(key, null as never)}
        className="-ml-4 self-start"
      >
        <Reset size={16} aria-hidden="true" />
        {resetLabel(key)}
      </Button>
    );
  const describe = (text: string | undefined) => (text === undefined ? {} : { description: text });
  const levelsOf = (key: LightSettingKey) => <SettingLevels setting={key} editing={level} />;
  const on = t`on`;
  const off = t`off`;

  // Auto light: on or off, and below the farm "Inherit".
  const autoValue = values.lightAuto ?? 'inherit';
  const autoFollowed = inherited?.lightAuto.value === 'on' ? on : off;

  // Idle limit.
  const idleValue = values.lightIdleMin;
  const idleFollowed = inherited === null ? 0 : inherited.lightIdleMin.value;
  const idleOptions = idle.options(idleValue ?? idleFollowed);
  if (inherited !== null) {
    idleOptions.unshift({
      id: FOLLOW,
      label: followLine('lightIdleMin', null, idle.word(idleFollowed)) ?? '',
    });
  }

  // Colour: ids are the stored `#rrggbb`, white included.
  const colourOf = (hex: string) => colourNames[colourOfHex(hex) ?? 'white'];
  const colourId = (hex: string | null) => (hex === null ? null : hex.toLowerCase());
  const colourOptions: SelectOption[] = COLOURS.map((entry) => ({
    id: entry.hex ?? '#ffffff',
    label: colourNames[entry.id],
  }));
  const colourValue = colourId(values.lightColour);
  if (colourValue !== null && !colourOptions.some((option) => option.id === colourValue)) {
    colourOptions.push({ id: colourValue, label: colourValue });
  }
  const colourFollowed = inherited?.lightColour.value ?? '#ffffff';
  if (inherited !== null) {
    colourOptions.unshift({
      id: FOLLOW,
      label: followLine('lightColour', null, colourOf(colourFollowed)) ?? '',
    });
  }

  const delay = bounds('lightOnDelayS');
  const grace = bounds('lightOffGraceS');
  const brightness = bounds('lightBrightnessPct');
  const number = (
    key: 'lightOnDelayS' | 'lightOffGraceS' | 'lightBrightnessPct',
    label: string,
    range: { minValue: number; maxValue: number },
    steps: { more: string; less: string },
    help: string,
    followed: (value: number) => string,
  ) => {
    const own = values[key];
    return inherited === null ? (
      <NumberField
        label={label}
        value={own ?? 0}
        onChange={(value: number) => onChange(key, value)}
        {...range}
        labelAside={levelsOf(key)}
        incrementLabel={steps.more}
        decrementLabel={steps.less}
        description={help}
      />
    ) : (
      <NumberField
        label={label}
        value={own}
        onChange={(value: number | null) => onChange(key, value)}
        placeholder={String(inherited[key].value)}
        {...range}
        labelAside={levelsOf(key)}
        incrementLabel={steps.more}
        decrementLabel={steps.less}
        description={emptyLine(key, followed(inherited[key].value))}
      />
    );
  };
  const control = values.lightControl;
  const controlFollowed =
    inherited === null ? undefined : controls[inherited.lightControl.value].name;

  return (
    <>
      <SegmentedControl
        label={t`Auto light`}
        layout="stacked"
        value={autoValue}
        onChange={(next) => onChange('lightAuto', next === 'inherit' ? null : next)}
        options={[
          ...(inherited === null ? [] : [{ id: 'inherit' as const, label: t`Inherit` }]),
          { id: 'on' as const, label: t`On` },
          { id: 'off' as const, label: t`Off` },
        ]}
        {...describe(
          inherited === null
            ? t`Switches a camera’s light on while someone looks at it. Off until you turn it on.`
            : followLine('lightAuto', values.lightAuto, autoFollowed),
        )}
        labelAside={levelsOf('lightAuto')}
      />
      <Select
        label={t`Idle limit`}
        layout="stacked"
        value={idleValue === null ? FOLLOW : String(idleValue)}
        onChange={(next) => onChange('lightIdleMin', next === FOLLOW ? null : Number(next))}
        options={idleOptions}
        labelAside={levelsOf('lightIdleMin')}
        description={
          inherited === null
            ? t`How long a screen may sit untouched before it lets go of the light. Never keeps it on while someone looks.`
            : followLine('lightIdleMin', values.lightIdleMin, idle.word(idleFollowed))
        }
      />
      {number(
        'lightOnDelayS',
        t`Turn-on delay, s`,
        delay,
        { more: t`A second more`, less: t`A second less` },
        t`How long to wait after the light switches on before a camera takes a picture.`,
        (value) => texts.seconds(value),
      )}
      {number(
        'lightOffGraceS',
        t`Off grace, s`,
        grace,
        { more: t`A second more`, less: t`A second less` },
        t`How long the light stays on after the last viewer left.`,
        (value) => texts.seconds(value),
      )}
      <div className="flex flex-col items-start gap-1">
        <ControlChoice
          label={t`Who controls the light`}
          aside={levelsOf('lightControl')}
          value={control}
          onChange={(next) => onChange('lightControl', next)}
          description={t`Some printers switch their own light. Say who is in charge.`}
        />
        {inherited !== null && controlFollowed !== undefined && (
          <p className="m-0 text-meta text-muted">
            {followLine('lightControl', control, controlFollowed)}
          </p>
        )}
        {reset('lightControl')}
      </div>
      {number(
        'lightBrightnessPct',
        t`Brightness, %`,
        brightness,
        { more: t`One percent more`, less: t`One percent less` },
        t`How bright a light that can dim shines when the manager turns it on.`,
        (value) => `${value} %`,
      )}
      <Select
        label={t`Colour`}
        layout="stacked"
        value={colourValue === null ? FOLLOW : colourValue}
        onChange={(next) => onChange('lightColour', next === FOLLOW ? null : next)}
        options={colourOptions}
        labelAside={levelsOf('lightColour')}
        description={
          inherited === null
            ? t`The colour of a light that has one, such as an LED strip. Other lights ignore it.`
            : followLine('lightColour', values.lightColour, colourOf(colourFollowed))
        }
      />
    </>
  );
}
