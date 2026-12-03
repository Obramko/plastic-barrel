import { Trans, useLingui } from '@lingui/react/macro';
import {
  checkThumbnailList,
  SERVICE_ACTIONS,
  type ServiceAction,
  type Settings,
  serviceFileName,
} from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { ApiError, useApi } from '../../app/api.ts';
import type { ServiceSettingKey } from '../../app/ownSettings.ts';
import { useSettings } from '../../app/settings.ts';
import { ChoiceCards } from '../../ui/ChoiceCards.tsx';
import { CopyButton } from '../../ui/CopyButton.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { InGroupContext } from '../../ui/FieldLabel.tsx';
import { Section } from '../../ui/Section.tsx';
import { Select } from '../../ui/Select.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useInheritedLabel } from './inheritedLabel.ts';
import { SettingLevels } from './SettingLevels.tsx';

/** The levels this block is edited at: the farm, a printer model, a profile or one printer. */
export type ServiceLevel = 'farm' | 'model' | 'profile' | 'printer';
type Source = 'farm' | 'model' | 'profile';
type Language = 'en' | 'uk';
type Style = Settings['serviceThumbnailStyle'];

/** The service file settings of one level; null leaves a model, a profile or a printer to inherit. */
export type ServiceValues = { [K in ServiceSettingKey]: Settings[K] | null };
/** What a level uses while its own value is empty, and the level it comes from. */
export type ServiceInherited = {
  [K in ServiceSettingKey]: { value: Settings[K]; from: Source };
};

export interface ServiceFilesSettingsProps {
  level: ServiceLevel;
  values: ServiceValues;
  /** What applies while a value is empty; null on the farm, which inherits nothing. */
  inherited: ServiceInherited | null;
  onChange: (changes: Partial<ServiceValues>) => void;
  /** The farm's language: the files are named and the pictures worded in it. */
  language: Language;
  /**
   * Whether the printers take UTF-8 in file names; without it the names are shown transliterated,
   * as the manager puts them there. The farm has no such value, so it shows them with UTF-8.
   */
  utf8?: boolean;
  /** Leaves out the block's own title, where a heading above already says "Service files". */
  withoutTitle?: boolean;
}

/** The farm's language, which names the files; English until the settings arrive. */
export function useFarmLanguage(): Language {
  return useSettings().data?.farm.language ?? 'en';
}

const SWITCH_KEY = {
  cleared: 'serviceFileCleared',
  cleared_all_rejected: 'serviceFileAllRejected',
  cleared_some_rejected: 'serviceFileSomeRejected',
  cleared_repeat: 'serviceFileRepeat',
  spool_replaced: 'serviceFileSpoolReplaced',
  repair: 'serviceFileRepair',
  repair_all_rejected: 'serviceFileRepairAllRejected',
} as const satisfies Record<ServiceAction, ServiceSettingKey>;

/** A picture longer than this on a side is shown at a third of its size, so a row stays a row. */
const SCALE_ABOVE = 240;
const INHERITED = 'inherited';

interface Size {
  width: number;
  height: number;
  format: string;
}

/** The sizes of a thumbnail list in Orca's form, the largest first; what does not parse is left out. */
function parseSizes(list: string): Size[] {
  const sizes = new Map<string, Size>();
  for (const item of list.split(',')) {
    const match = /^\s*(\d+)x(\d+)\/(\w+)\s*$/.exec(item);
    if (match === null) continue;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (width < 1 || height < 1 || width > 1024 || height > 1024) continue;
    const key = `${width}x${height}`;
    if (!sizes.has(key)) sizes.set(key, { width, height, format: match[3]?.toUpperCase() ?? '' });
  }
  return [...sizes.values()].sort((a, b) => b.width * b.height - a.width * a.height);
}

/** Whether a sizes value that a person typed is refused: set, and not a list of `WxH/FORMAT`. */
export function serviceSizesRefused(values: Pick<ServiceValues, 'serviceThumbnails'>): boolean {
  const text = values.serviceThumbnails;
  return text !== null && !checkThumbnailList(text);
}

/** How long the examples wait for the person to stop typing the sizes. */
const SETTLE_MS = 400;

/**
 * The sizes the examples are drawn at: they follow the field after a short pause, and a value that
 * is not a list of sizes leaves the last good ones in place, so a half-typed size draws nothing.
 */
function useSettledSizes(text: string): Size[] {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    if (text === settled || !checkThumbnailList(text)) return;
    const timer = setTimeout(() => setSettled(text), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [text, settled]);
  return parseSizes(settled);
}

function isScaled(size: Size): boolean {
  return Math.max(size.width, size.height) > SCALE_ABOVE;
}

/** The server draws every format the manager can as PNG, so a size is asked for by its pixels only. */
function pictureUrl(action: ServiceAction, size: Size, style: Style, language: Language): string {
  const query = new URLSearchParams({
    action,
    width: String(size.width),
    height: String(size.height),
    style,
    language,
  });
  return `/api/service-files/thumbnail?${query.toString()}`;
}

/** One drawn example, at its real size or at a third of it. */
function Picture({
  action,
  size,
  style,
  language,
  shownAs,
}: {
  action: ServiceAction;
  size: { width: number; height: number };
  style: Style;
  language: Language;
  /** The pixels it takes on the page; the server still draws the real size. */
  shownAs?: { width: number; height: number };
}) {
  const shown = shownAs ?? size;
  return (
    <img
      src={pictureUrl(action, { ...size, format: 'PNG' }, style, language)}
      alt=""
      width={shown.width}
      height={shown.height}
      className="h-auto max-w-full shrink-0 border border-rule"
    />
  );
}

/** A size as the page shows it: real, or a third. */
function shownSize(size: Size): { width: number; height: number } {
  return isScaled(size)
    ? { width: Math.round(size.width / 3), height: Math.round(size.height / 3) }
    : size;
}

const label = (size: Size) => `${size.width}x${size.height}`;

/** The text of the macros, to copy into printer.cfg. */
function Macros() {
  const { t } = useLingui();
  const api = useApi();
  const macros = useQuery({
    queryKey: ['service-files', 'macros'],
    queryFn: async () => {
      const { data, response } = await api.GET('/api/service-files/macros');
      if (data === undefined) throw new ApiError('GET service file macros', response.status);
      return data;
    },
  });
  return (
    <Section title={t`Macros`} className="gap-3">
      <p className="m-0 max-w-prose text-meta text-muted">
        <Trans>
          The same actions as Klipper macros, for a button or a menu of your own. The manager writes
          nothing into the printer’s configuration: copy this into printer.cfg yourself.
        </Trans>
      </p>
      {macros.data === undefined ? (
        <p role={macros.isError ? 'alert' : 'status'} className="m-0 text-muted">
          {macros.isError ? (
            <Trans>Could not load the macros.</Trans>
          ) : (
            <Trans>Loading the macros…</Trans>
          )}
        </p>
      ) : (
        <>
          <textarea
            readOnly
            wrap="off"
            rows={12}
            spellCheck={false}
            aria-label={t`Macro text`}
            value={macros.data.text}
            className="field mono min-w-0 resize-y p-3 text-meta text-text outline-brass-hi data-[focus-visible]:outline-2 focus-visible:outline-2 focus-visible:outline-offset-2"
          />
          <div>
            <CopyButton variant="plain" text={macros.data.text} label={t`Copy`} />
          </div>
        </>
      )}
    </Section>
  );
}

/** One file: its picture, its name, what it does and its switch. */
function FileRow({
  action,
  level,
  values,
  inherited,
  onChange,
  sizes,
  style,
  language,
  utf8 = true,
}: ServiceFilesSettingsProps & { action: ServiceAction; sizes: Size[]; style: Style }) {
  const { t } = useLingui();
  const inheritedLabel = useInheritedLabel();
  const titleId = useId();
  const stateId = useId();
  const key = SWITCH_KEY[action];
  const texts: Record<ServiceAction, { title: string; what: string }> = {
    cleared: {
      title: t`Cleared`,
      what: t`Clears the plate. Rejects already known, such as excluded objects, stay rejected.`,
    },
    cleared_all_rejected: {
      title: t`Cleared, all rejected`,
      what: t`Clears the plate with every part rejected.`,
    },
    cleared_some_rejected: {
      title: t`Cleared, some rejected`,
      what: t`Clears the plate. The run needs details: it waits until someone enters the numbers.`,
    },
    cleared_repeat: {
      title: t`Cleared, repeat`,
      what: t`Clears the plate and prints the same version again. When something stands in the way, nothing starts and a notification says why.`,
    },
    spool_replaced: {
      title: t`Spool replaced`,
      what: t`Binds a new full spool of the same filament to the printer.`,
    },
    repair: {
      title: t`Repair`,
      what: t`Puts the printer out of service, as the "Out of service" button does. Bring it back in the app.`,
    },
    repair_all_rejected: {
      title: t`Repair, all rejected`,
      what: t`Clears the plate with every part rejected and puts the printer out of service in the same step. With nothing waiting it only puts the printer out of service. Bring it back in the app.`,
    },
  };
  const { title, what } = texts[action];
  const heading = (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span id={titleId} className="font-semibold">
        {title}
      </span>
      <span className="mono text-meta text-muted [overflow-wrap:anywhere]">
        {serviceFileName(action, language, utf8)}
      </span>
      <p className="m-0 max-w-prose">{what}</p>
    </div>
  );

  if (level === 'farm') {
    const on = values[key] === 'on';
    const largest = sizes[0];
    return (
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="sr-only">{title}</legend>
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start @2xl:items-center gap-x-4 gap-y-1 py-3 @2xl:grid-cols-[auto_minmax(0,1fr)_auto]">
          <div className="row-span-2 @2xl:row-span-1">
            {largest !== undefined && (
              <Picture
                action={action}
                size={largest}
                shownAs={shownSize(largest)}
                style={style}
                language={language}
              />
            )}
          </div>
          {heading}
          <div className="col-start-2 flex flex-wrap items-center gap-x-3 @2xl:col-start-3 @2xl:justify-end">
            <Switch
              isSelected={on}
              onChange={(next) =>
                onChange({ [key]: next ? 'on' : 'off' } as Partial<ServiceValues>)
              }
              aria-labelledby={`${titleId} ${stateId}`}
            >
              <span id={stateId} className="min-w-[4.5rem]">
                {on ? <Trans>On</Trans> : <Trans>Off</Trans>}
              </span>
            </Switch>
            <SettingLevels setting={key} editing="farm" />
          </div>
        </div>
      </fieldset>
    );
  }

  const stored = values[key];
  const effective = stored ?? inherited?.[key].value ?? 'off';
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className="sr-only">{title}</legend>
      <div className="grid gap-x-4 gap-y-3 py-4 @xl:grid-cols-[auto_minmax(0,1fr)] @4xl:grid-cols-[auto_minmax(0,1fr)_19rem] @xl:items-center">
        <div className="flex flex-wrap items-end gap-2">
          {sizes.map((size) => (
            <Picture
              key={label(size)}
              action={action}
              size={size}
              shownAs={shownSize(size)}
              style={style}
              language={language}
            />
          ))}
        </div>
        {heading}
        <Select
          className="@xl:col-start-2 @4xl:col-start-3"
          label={title}
          labelHidden
          layout="stacked"
          value={stored ?? INHERITED}
          onChange={(next) =>
            onChange({ [key]: next === INHERITED ? null : next } as Partial<ServiceValues>)
          }
          options={[
            {
              id: INHERITED,
              label: inheritedLabel(effective === 'on' ? t`on` : t`off`, inherited?.[key].from),
            },
            { id: 'on', label: t`On` },
            { id: 'off', label: t`Off` },
          ]}
        />
      </div>
    </fieldset>
  );
}

/**
 * Whether a repeat stops on a spool that may run short (M2c spec 6.2). It covers every repeat, from
 * the printer's file, the bot and the app, so it stands beside the files rather than in one of them.
 */
function RepeatSpoolField({ level, values, inherited, onChange }: ServiceFilesSettingsProps) {
  const { t } = useLingui();
  const inheritedLabel = useInheritedLabel();
  const helpId = useId();
  const title = t`Stop a repeat when the spool may run short`;
  const help = t`For “Cleared, repeat” from the printer, the bot and the app. On: with 40 g left on the spool, a plate of 55 g repeats only when someone comes to change the spool soon after it runs out, within the time of “Runout advice for idle printers up to”; otherwise it does not, and a notification says why. Off: it repeats, and you change the spool when it runs out. Every other reason still stops a repeat.`;

  if (level === 'farm') {
    return (
      <FieldGroup legend={t`Repeating a plate`}>
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Switch
              isSelected={values.repeatStopsOnShortSpool === 'on'}
              onChange={(on) => onChange({ repeatStopsOnShortSpool: on ? 'on' : 'off' })}
              aria-describedby={helpId}
            >
              {title}
            </Switch>
            <SettingLevels setting="repeatStopsOnShortSpool" editing="farm" />
          </div>
          <p id={helpId} className="m-0 max-w-prose text-meta text-muted">
            {help}
          </p>
        </div>
      </FieldGroup>
    );
  }

  const stored = values.repeatStopsOnShortSpool;
  const effective = stored ?? inherited?.repeatStopsOnShortSpool.value ?? 'on';
  return (
    <Select
      label={title}
      layout="stacked"
      description={help}
      value={stored ?? INHERITED}
      onChange={(next) =>
        onChange({ repeatStopsOnShortSpool: next === INHERITED ? null : (next as 'on' | 'off') })
      }
      options={[
        {
          id: INHERITED,
          label: inheritedLabel(
            effective === 'on' ? t`on` : t`off`,
            inherited?.repeatStopsOnShortSpool.from,
          ),
        },
        { id: 'on', label: t`On` },
        { id: 'off', label: t`Off` },
      ]}
    />
  );
}

/**
 * The six service files with their pictures, switches and descriptions, the sizes and the style of
 * the pictures, and on the farm the macros (M2c spec 5.1 to 5.4, mockup S1). On the farm the
 * switches are set for the whole farm; on a model or a profile each one may inherit, and the
 * examples are drawn at the sizes that apply there.
 */
export function ServiceFilesSettings(props: ServiceFilesSettingsProps) {
  const { t } = useLingui();
  const inheritedLabel = useInheritedLabel();
  const { level, values, inherited, onChange, language, withoutTitle = false } = props;
  const isFarm = level === 'farm';
  const listText = values.serviceThumbnails ?? inherited?.serviceThumbnails.value ?? '';
  const typedSizes = parseSizes(listText);
  const sizes = useSettledSizes(listText);
  const style: Style =
    values.serviceThumbnailStyle ?? inherited?.serviceThumbnailStyle.value ?? 'coloured';
  const styleWords = (value: Style) => (value === 'dark' ? t`dark ground` : t`coloured ground`);
  const stored = values.serviceThumbnails;
  const refused = stored !== null && !checkThumbnailList(stored);
  const others = [
    ...new Set(typedSizes.map((size) => size.format).filter((format) => format !== 'PNG')),
  ];
  const unsupported = others.length === 0 ? null : others.join(', ');
  const intro = {
    farm: t`Files the manager keeps on each printer. Start one from the printer’s screen and the manager records what happened to the plate, with no phone at hand. Each one is off until you turn it on, except Repair, which is on from the start; turned off, the manager removes its own file and nothing else.`,
    model: t`For every printer of this model; a profile or a printer can still set its own. The pictures are at this model’s sizes.`,
    profile: t`For every printer with this profile; a printer can still set its own. The pictures are at this profile’s real sizes.`,
    printer: t`For this printer only; an empty value follows its profile, its model or the farm. The pictures are at the sizes that apply to this printer.`,
  }[level];

  const sizesDescription = (() => {
    if (isFarm) {
      return t`Width x height and format, as Orca writes them. A format the manager cannot draw, such as COLPIC, becomes PNG of the same size. A profile imported from Orca brings its own sizes. When they change, the files go to the printers again.`;
    }
    const value = (inherited?.serviceThumbnails.value ?? '').replaceAll(',', ', ');
    const from = inherited?.serviceThumbnails.from ?? 'farm';
    const parts = [
      unsupported === null
        ? null
        : t`The manager cannot draw ${unsupported} and writes PNG of the same size.`,
      {
        farm: t`Empty uses the farm value: ${value}.`,
        model: t`Empty uses the model’s value: ${value}.`,
        profile: t`Empty uses the profile’s value: ${value}.`,
      }[from],
    ];
    return parts.filter((part) => part !== null).join(' ');
  })();

  const scaledSizes = sizes.filter(isScaled).map(label).join(', ');
  const realSizes = sizes
    .filter((size) => !isScaled(size))
    .map(label)
    .join(', ');
  const caption =
    scaledSizes !== '' && realSizes !== ''
      ? t`Pictures at the farm’s sizes: ${scaledSizes} shown at a third, ${realSizes} at real size.`
      : scaledSizes !== ''
        ? t`Pictures at the farm’s sizes: ${scaledSizes}, shown at a third of their size.`
        : t`Pictures at the farm’s sizes: ${realSizes}, at real size.`;

  const sizeField = (
    <TextField
      label={isFarm ? t`Sizes and formats` : t`Thumbnail sizes and formats`}
      value={stored ?? ''}
      onChange={(next) => onChange({ serviceThumbnails: !isFarm && next === '' ? null : next })}
      placeholder={inherited?.serviceThumbnails.value ?? ''}
      description={sizesDescription}
      errorMessage={
        refused
          ? t`Write sizes as 32x32/PNG, separated by commas. Each side is 1 to 1024 pixels.`
          : null
      }
      labelAside={isFarm ? <SettingLevels setting="serviceThumbnails" editing="farm" /> : undefined}
    />
  );

  const examples = (value: Style): ReactNode =>
    SERVICE_ACTIONS.map((action) => (
      <img
        key={action}
        src={pictureUrl(action, { width: 96, height: 96, format: 'PNG' }, value, language)}
        alt=""
        width={48}
        height={48}
        className="border border-rule"
      />
    ));
  const styleOptions = [
    {
      id: 'coloured' as const,
      label: t`Coloured ground`,
      description: t`Stands out among the dark pictures of plates.`,
      example: examples('coloured'),
    },
    {
      id: 'dark' as const,
      label: t`Dark ground`,
      description: t`Looks like the pictures of plates.`,
      example: examples('dark'),
    },
  ];

  const rows = SERVICE_ACTIONS.map((action) => (
    <FileRow key={action} {...props} action={action} sizes={sizes} style={style} />
  ));

  if (!isFarm) {
    const body = (
      <>
        {sizeField}
        <Select
          label={t`Style`}
          layout="stacked"
          value={values.serviceThumbnailStyle ?? INHERITED}
          onChange={(next) =>
            onChange({ serviceThumbnailStyle: next === INHERITED ? null : (next as Style) })
          }
          options={[
            {
              id: INHERITED,
              label: inheritedLabel(styleWords(style), inherited?.serviceThumbnailStyle.from),
            },
            { id: 'coloured', label: t`Coloured ground` },
            { id: 'dark', label: t`Dark ground` },
          ]}
        />
        <div className="@container flex flex-col divide-y divide-rule border-rule border-t">
          {rows}
        </div>
        <RepeatSpoolField {...props} />
      </>
    );
    // `data-wide` lets a dialog keep its other fields narrow and give this block the room it needs.
    return withoutTitle ? (
      <div data-wide className="flex min-w-0 flex-col gap-4">
        <p className="m-0 max-w-prose text-meta text-muted">{intro}</p>
        <InGroupContext.Provider value={true}>{body}</InGroupContext.Provider>
      </div>
    ) : (
      <div data-wide className="min-w-0">
        <FieldGroup legend={t`Service files`} description={intro}>
          {body}
        </FieldGroup>
      </div>
    );
  }

  const strip = sizes.slice(1);
  return (
    <>
      <FieldGroup legend={t`Service files`} description={intro}>
        <div className="@container flex flex-col divide-y divide-rule border-rule border-y">
          {rows}
        </div>
        <p className="m-0 text-meta text-muted">{caption}</p>
        {strip.map((size) => (
          <div key={label(size)} className="flex flex-wrap items-end gap-2">
            {SERVICE_ACTIONS.map((action) => (
              <Picture
                key={action}
                action={action}
                size={size}
                shownAs={shownSize(size)}
                style={style}
                language={language}
              />
            ))}
          </div>
        ))}
      </FieldGroup>
      <div className="border-rule border-t pt-6">
        <RepeatSpoolField {...props} />
      </div>
      <div className="border-rule border-t pt-6">
        <FieldGroup legend={t`Thumbnails`}>
          {sizeField}
          <ChoiceCards<Style>
            label={t`Style`}
            columns={2}
            value={style}
            onChange={(next) => onChange({ serviceThumbnailStyle: next })}
            options={styleOptions}
            labelAside={<SettingLevels setting="serviceThumbnailStyle" editing="farm" />}
          />
        </FieldGroup>
      </div>
      <Macros />
    </>
  );
}
