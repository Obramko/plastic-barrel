import { ChevronDown } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useId, useState } from 'react';
import {
  Button as AriaButton,
  type Color,
  ColorArea,
  ColorField,
  ColorSlider,
  ColorSwatch,
  ColorSwatchPicker,
  ColorSwatchPickerItem,
  ColorThumb,
  Dialog,
  DialogTrigger,
  I18nProvider,
  Input,
  Label,
  LabelContext,
  Popover,
  parseColor,
  SliderTrack,
} from 'react-aria-components';
import { FieldLabel, type FieldLabelSize } from './FieldLabel.tsx';

/** A colour offered as a swatch: its `#rrggbb` value and the name a person knows it by. */
export interface ColourSwatch {
  hex: string;
  name: string;
}

const HEX = /^#?[0-9a-f]{6}$/i;
/** Selects no swatch: fully transparent, which no swatch is. */
const NONE = '#00000000';
/** Where the shade area and the hue slider start while there is no colour yet. */
const START = parseColor('hsb(0, 0%, 50%)');

/** `#rrggbb` in lower case, or null when the value is not a six-digit hex colour. */
export function normalHex(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return HEX.test(trimmed) ? `#${trimmed.replace('#', '').toLowerCase()}` : null;
}

/**
 * The swatches to offer: the farm's colours first, each value once, then the basic colours the farm
 * does not already have.
 */
export function swatchGroups(
  farm: readonly ColourSwatch[],
  basic: readonly ColourSwatch[],
): { farm: ColourSwatch[]; basic: ColourSwatch[] } {
  const seen = new Set<string>();
  const once = (list: readonly ColourSwatch[]) =>
    list.flatMap((swatch) => {
      const hex = normalHex(swatch.hex);
      if (hex === null || seen.has(hex)) return [];
      seen.add(hex);
      return [{ hex, name: swatch.name }];
    });
  const first = once(farm);
  return { farm: first, basic: once(basic) };
}

function hexOfColour(colour: Color): string {
  return colour.toString('hex').toLowerCase();
}

function shadeOf(hex: string | null): Color {
  return hex === null ? START : parseColor(hex).toFormat('hsb');
}

export interface ColourChooserProps {
  label: string;
  /** `#rrggbb`, or null for no colour. */
  value: string | null;
  /**
   * Called with `#rrggbb` in lower case, or null when the person empties the colour code; a picked
   * swatch also gives its name.
   */
  onChange: (hex: string | null, name?: string) => void;
  /** The colours the farm already has, offered first; a value that repeats is offered once. */
  farmColours: readonly ColourSwatch[];
  /** A hint under the button. */
  description?: string | undefined;
  labelSize?: FieldLabelSize;
  /**
   * Draws only a swatch button named by `label`, for a row where a text field beside it already
   * shows the colour.
   */
  labelHidden?: boolean;
}

/**
 * Picks a colour without typing a code: a button that shows the colour and opens the farm's colours,
 * a basic set, a shade area with a hue slider for any other colour, and a colour code field.
 */
export function ColourChooser({
  label,
  value: raw,
  onChange,
  farmColours,
  description,
  labelSize,
  labelHidden = false,
}: ColourChooserProps) {
  const { t, i18n } = useLingui();
  const value = normalHex(raw);
  const labelId = useId();
  const valueId = useId();
  const hintId = useId();
  const basic: ColourSwatch[] = [
    { hex: '#ffffff', name: t`white` },
    { hex: '#000000', name: t`black` },
    { hex: '#808080', name: t`grey` },
    { hex: '#e53935', name: t`red` },
    { hex: '#fb8c00', name: t`orange` },
    { hex: '#fdd835', name: t`yellow` },
    { hex: '#43a047', name: t`green` },
    { hex: '#1e88e5', name: t`blue` },
    { hex: '#8e24aa', name: t`purple` },
    { hex: '#ec407a', name: t`pink` },
    { hex: '#795548', name: t`brown` },
  ];
  const groups = swatchGroups(farmColours, basic);
  const name =
    value === null
      ? null
      : ([...groups.farm, ...groups.basic].find((swatch) => swatch.hex === value)?.name ?? null);

  const swatch = (
    <span
      aria-hidden="true"
      className="size-6 shrink-0 rounded-full border border-control-edge"
      style={{ background: value ?? 'transparent' }}
    />
  );

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {!labelHidden && (
        <LabelContext.Provider value={{ id: labelId, elementType: 'span' }}>
          <FieldLabel {...(labelSize === undefined ? {} : { labelSize })}>{label}</FieldLabel>
        </LabelContext.Provider>
      )}
      <DialogTrigger>
        {labelHidden ? (
          <AriaButton
            aria-label={label}
            className="field inline-flex size-11 kiosk:size-13 shrink-0 cursor-pointer items-center justify-center outline-brass-hi data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2"
          >
            {swatch}
          </AriaButton>
        ) : (
          <AriaButton
            aria-labelledby={`${labelId} ${valueId}`}
            {...(description === undefined ? {} : { 'aria-describedby': hintId })}
            className="field flex min-h-11 w-full cursor-pointer items-center gap-2 px-3 text-left text-text outline-brass-hi data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2"
          >
            {swatch}
            <span id={valueId} className="flex min-w-0 grow items-baseline gap-2">
              {value === null ? (
                <span className="text-muted">{t`Choose a colour`}</span>
              ) : (
                <>
                  {name !== null && <span className="truncate">{name}</span>}
                  <span className="mono text-meta text-muted">{value}</span>
                </>
              )}
            </span>
            <ChevronDown size={16} aria-hidden="true" className="shrink-0 text-muted" />
          </AriaButton>
        )}
        <Popover
          placement="bottom start"
          className="popup max-h-[min(36rem,80dvh)] w-80 kiosk:w-96 max-w-[calc(100vw-2rem)] overflow-y-auto p-3"
        >
          <Dialog aria-label={label} className="flex flex-col gap-4 outline-none">
            {({ close }) => (
              <I18nProvider locale={i18n.locale}>
                {groups.farm.length > 0 && (
                  <SwatchGroup
                    title={t`This farm’s colours`}
                    swatches={groups.farm}
                    value={value}
                    onPick={(hex, name) => {
                      onChange(hex, name);
                      close();
                    }}
                  />
                )}
                <SwatchGroup
                  title={t`Basic colours`}
                  swatches={groups.basic}
                  value={value}
                  onPick={(hex, name) => {
                    onChange(hex, name);
                    close();
                  }}
                />
                <AnyColour value={value} onChange={(hex) => onChange(hex)} />
              </I18nProvider>
            )}
          </Dialog>
        </Popover>
      </DialogTrigger>
      {description !== undefined && (
        <p id={hintId} className="m-0 text-meta text-muted">
          {description}
        </p>
      )}
    </div>
  );
}

/**
 * Any colour without typing a code: a shade area with a hue slider, and the colour code field. Gives
 * `#rrggbb` in lower case, or null when the person empties the code.
 */
export function AnyColour({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (hex: string | null) => void;
}) {
  const { t } = useLingui();
  // The shade keeps its hue apart from the value: a grey has none, and the slider must not jump back.
  const [shade, setShade] = useState(() => shadeOf(value));
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    if (value === null || hexOfColour(shade) !== value) setShade(shadeOf(value));
  }
  function pickShade(next: Color) {
    setShade(next);
    const hex = hexOfColour(next);
    if (hex !== value) onChange(hex);
  }
  return (
    <>
      <div className="flex flex-col gap-2">
        <p className="m-0 font-medium text-meta text-muted">{t`Any colour`}</p>
        <ColorArea
          aria-label={t`Shade`}
          colorSpace="hsb"
          xChannel="saturation"
          yChannel="brightness"
          value={shade}
          onChange={pickShade}
          className="h-36 w-full rounded-control"
        >
          <ColorThumb className={THUMB} />
        </ColorArea>
        <ColorSlider
          channel="hue"
          colorSpace="hsb"
          value={shade}
          onChange={pickShade}
          className="flex flex-col gap-1"
        >
          <Label className="text-meta text-muted">{t`Hue`}</Label>
          <SliderTrack className="relative h-11 w-full rounded-control desk:pointer-fine:h-8 kiosk:h-11">
            <ColorThumb className={`top-1/2 ${THUMB}`} />
          </SliderTrack>
        </ColorSlider>
      </div>
      <ColorField
        value={value}
        onChange={(next) => onChange(next === null ? null : hexOfColour(next))}
        className="flex flex-col gap-1"
      >
        <Label className="font-medium text-meta text-muted">{t`Colour code`}</Label>
        <Input
          placeholder="#1a1a1a"
          className="field mono min-h-11 w-40 px-3 text-label text-text desk:text-body outline-brass-hi placeholder:text-faint data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2"
        />
      </ColorField>
    </>
  );
}

const THUMB =
  'size-5 rounded-full border-2 border-text shadow-thumb outline-brass-hi data-[dragging]:size-6 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2';

/** One group of swatches: Tab reaches it, the arrow keys move inside, Enter or a click picks. */
function SwatchGroup({
  title,
  swatches,
  value,
  onPick,
}: {
  title: string;
  swatches: readonly ColourSwatch[];
  value: string | null;
  onPick: (hex: string, name: string | undefined) => void;
}) {
  const titleId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <p id={titleId} className="m-0 font-medium text-meta text-muted">
        {title}
      </p>
      <ColorSwatchPicker
        aria-labelledby={titleId}
        value={value ?? NONE}
        onChange={(colour) => {
          const hex = hexOfColour(colour);
          onPick(hex, swatches.find((swatch) => swatch.hex === hex)?.name);
        }}
        className="flex flex-wrap gap-1 outline-none"
      >
        {swatches.map((swatch) => (
          <ColorSwatchPickerItem
            key={swatch.hex}
            color={swatch.hex}
            className="flex size-11 kiosk:size-16 cursor-pointer items-center justify-center rounded-full outline-brass-hi data-[selected]:shadow-[inset_0_0_0_2px_var(--color-brass-hi)] data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-1"
          >
            <ColorSwatch
              colorName={swatch.name}
              className="size-8 kiosk:size-12 rounded-full border border-control-edge"
            />
          </ColorSwatchPickerItem>
        ))}
      </ColorSwatchPicker>
    </div>
  );
}
