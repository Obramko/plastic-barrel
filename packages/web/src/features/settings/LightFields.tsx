import { ChevronDown } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { LIGHT_CONTROLS, type LightControl } from '@plastic-barrel/core';
import type { ReactNode } from 'react';
import {
  KIND_PARAMS,
  LIGHT_KINDS,
  type LightCandidates,
  type LightKind,
} from '../../app/lightDescriptors.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { ComboBox, type ComboBoxOption } from '../../ui/ComboBox.tsx';
import { FieldGroup } from '../../ui/FieldGroup.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { COLOURS, colourOfHex, useColourNames } from '../printer/lightColours.ts';
import {
  type DraftProblems,
  FOLLOWS_COLOUR,
  type LightDefaults,
  type LightDraft,
  supportsBrightness,
  supportsColour,
  WHITE,
  withKind,
} from './lightDraft.ts';
import { useControlTexts, useKindNames } from './lightTexts.ts';
import { bounds, useSettingTexts } from './texts.ts';

/** The choice of a drop-down that leaves the value to the settings. */
const FOLLOW = 'follow';

/** Where the cameras of a light come from. */
export type CameraChoice =
  /** The printer is known: one checkbox per camera it has. */
  | { picked: true; names: readonly string[] }
  /** Cameras differ per printer, so the names are typed. */
  | { picked: false };

export interface LightFieldsProps {
  draft: LightDraft;
  onChange: (draft: LightDraft) => void;
  /** What the printer reports; undefined while it is asked, null when it could not be. */
  candidates: LightCandidates | null | undefined;
  /** Where the candidates come from, for the heading over them. */
  reportedBy: 'printer' | 'model';
  problems: DraftProblems | null;
  /** The server's refusal of the address, shown by the field. */
  addressError: string | null;
  /** The line under the name; what other screens call the light by. */
  nameHint?: string;
  cameras: CameraChoice;
  /** What an empty own value follows. */
  follows: LightDefaults;
  whose: 'printer' | 'farm';
  /** Fields between the kind's own and the cameras, such as the printers a shared light serves. */
  between?: ReactNode;
  /** Puts the cursor in the name field, for a form that has just opened. */
  autoFocus?: boolean;
  /** Puts the cameras and the light's own values behind a line that opens them; open when `open`. */
  fold?: { open: boolean };
}

/** The text of a candidate list: names in the order the printer gave them, each once. */
function names(list: readonly string[] | undefined | null): ComboBoxOption[] {
  return [...new Set(list ?? [])].map((name) => ({ id: name, label: name }));
}

/**
 * The form of one light: its name, its kind, the fields only that kind has, the cameras it lights
 * and the values it carries itself. Used for a light of a model, a profile or a printer, and for a
 * shared light (camera light spec, sections 2, 3 and 7).
 */
export function LightFields({
  draft,
  onChange,
  candidates,
  reportedBy,
  problems,
  addressError,
  nameHint,
  cameras,
  follows,
  whose,
  between,
  fold,
  autoFocus = false,
}: LightFieldsProps) {
  const { t } = useLingui();
  const texts = useSettingTexts();
  const kindNames = useKindNames();
  const controls = useControlTexts();
  const colourNames = useColourNames();
  const set = (changes: Partial<LightDraft>) => onChange({ ...draft, ...changes });
  const setParam = (key: string, value: string) =>
    set({ params: { ...draft.params, [key]: value } });

  const optionsLabel =
    reportedBy === 'model' ? t`Reported by printers of this model` : t`Reported by the printer`;
  const footer = t`Not listed, or the printer is offline? Type the name.`;
  const reported = candidates === undefined || candidates === null ? null : candidates;
  const missing =
    candidates === null ? t`The printer did not report its lights. Type the name.` : undefined;
  const lists: Record<string, readonly ComboBoxOption[]> = {
    pin: names(reported?.pins.map((pin) => pin.name)),
    led: names(reported?.leds.map((led) => led.name)),
    onMacro: names(reported?.macros),
    offMacro: names(reported?.macros),
    device: names(reported?.devices?.map((device) => device.name)),
    strip: names(reported?.strips),
  };
  const labels: Record<string, string> = {
    pin: t`Pin`,
    led: t`LED`,
    onMacro: t`Macro that turns it on`,
    offMacro: t`Macro that turns it off`,
    device: t`Power device`,
    strip: t`WLED strip`,
    address: t`Address`,
  };
  const empties: Record<string, string> = {
    pin: t`Say which pin it is.`,
    led: t`Say which LED it is.`,
    onMacro: t`Say which macro turns it on.`,
    offMacro: t`Say which macro turns it off.`,
    device: t`Say which power device it is.`,
    strip: t`Say which WLED strip it is.`,
    address: t`Give the address of the controller.`,
  };
  const problem = (key: string) =>
    problems?.params.includes(key) === true ? empties[key] : undefined;

  const locked =
    draft.kind === 'moonraker_power' &&
    reported?.devices?.some(
      (device) => device.name === (draft.params.device ?? '').trim() && device.lockedWhilePrinting,
    ) === true;

  // An LED the printer reports with a white channel alone has no colour to choose.
  const whiteOnly =
    draft.kind === 'klipper_led' &&
    reported?.leds.find(
      (led) => led.name.toLowerCase() === (draft.params.led ?? '').trim().toLowerCase(),
    )?.colour === false;

  const seconds = (count: number) => texts.seconds(count);
  const emptyLine = (value: string) =>
    whose === 'printer'
      ? t`Empty uses the printer’s value: ${value}.`
      : t`Empty uses the farm value: ${value}.`;
  const followed = whose === 'printer' ? t`Printer’s value` : t`Farm value`;
  const brightnessFollows = `${follows.brightnessPct} %`;
  const colourOptions = [
    {
      id: FOLLOW,
      label: `${followed}: ${colourNames[colourOfHex(follows.colour) ?? 'white'] ?? follows.colour}`,
    },
    ...COLOURS.map((entry) => ({ id: entry.hex ?? WHITE, label: colourNames[entry.id] })),
  ];
  // A colour set through the API that the list does not have still shows as chosen.
  const colourChoice = draft.colour === FOLLOWS_COLOUR ? FOLLOW : draft.colour;
  if (!colourOptions.some((option) => option.id === colourChoice)) {
    colourOptions.push({ id: colourChoice, label: colourChoice });
  }
  const controlOptions = [
    { id: FOLLOW, label: `${followed}: ${controls[follows.control].name}` },
    ...LIGHT_CONTROLS.map((control) => ({ id: control, label: controls[control].name })),
  ];
  const delay = bounds('lightOnDelayS');
  const grace = bounds('lightOffGraceS');
  const level = bounds('lightBrightnessPct');

  return (
    <>
      <TextField
        label={t`Light name`}
        value={draft.name}
        onChange={(name) => set({ name })}
        autoFocus={autoFocus}
        maxLength={40}
        errorMessage={
          problems?.name === 'empty'
            ? t`Give the light a name.`
            : problems?.name === 'pattern'
              ? t`Use letters, digits, spaces, dots, dashes and underscores.`
              : problems?.name === 'taken'
                ? t`Another light here already has this name.`
                : null
        }
        {...(nameHint === undefined ? {} : { description: nameHint })}
      />
      <Select
        label={t`Kind`}
        layout="stacked"
        value={draft.kind}
        onChange={(kind) => onChange(withKind(draft, kind as LightKind))}
        options={LIGHT_KINDS.map((kind) => ({ id: kind, label: kindNames[kind] }))}
      />
      {KIND_PARAMS[draft.kind].map((key) =>
        key === 'address' ? (
          <TextField
            key={key}
            label={labels[key] ?? key}
            value={draft.params[key] ?? ''}
            onChange={(value) => setParam(key, value)}
            description={t`Only addresses in private networks: 10.x, 172.16-31.x, 192.168.x.`}
            errorMessage={addressError ?? problem(key)}
          />
        ) : (
          <ComboBox
            key={key}
            label={labels[key] ?? key}
            value={draft.params[key] ?? ''}
            onChange={(value) => setParam(key, value)}
            options={lists[key] ?? []}
            optionsLabel={optionsLabel}
            footer={footer}
            mono
            {...(missing === undefined ? {} : { description: missing })}
            errorMessage={problem(key)}
          />
        ),
      )}
      {draft.kind === 'klipper_macro' && (
        <Alert tone="warning">
          <Trans>
            A macro can do anything the printer can do. What it does is the administrator’s
            responsibility. It runs during a print too. The manager cannot tell whether it is on.
          </Trans>
        </Alert>
      )}
      {locked && (
        <Alert tone="info">
          <Trans>
            This device is locked while printing. Moonraker refuses to switch it during a print.
          </Trans>
        </Alert>
      )}
      {between}
      <Extras fold={fold}>
        <LightCameras draft={draft} cameras={cameras} onChange={onChange} />
        <FieldGroup
          legend={t`Own values for this light`}
          description={
            whose === 'printer'
              ? t`Each one left empty follows the printer.`
              : t`Each one left empty follows the farm.`
          }
        >
          <NumberField
            label={t`Turn-on delay, s`}
            value={draft.onDelayS}
            onChange={(onDelayS: number | null) => set({ onDelayS })}
            placeholder={String(follows.onDelayS)}
            {...delay}
            incrementLabel={t`A second more`}
            decrementLabel={t`A second less`}
            description={emptyLine(seconds(follows.onDelayS))}
          />
          <NumberField
            label={t`Off grace, s`}
            value={draft.offGraceS}
            onChange={(offGraceS: number | null) => set({ offGraceS })}
            placeholder={String(follows.offGraceS)}
            {...grace}
            incrementLabel={t`A second more`}
            decrementLabel={t`A second less`}
            description={emptyLine(seconds(follows.offGraceS))}
          />
          <Select
            label={t`Who controls`}
            layout="stacked"
            value={draft.control ?? FOLLOW}
            onChange={(control) =>
              set({ control: control === FOLLOW ? null : (control as LightControl) })
            }
            options={controlOptions}
          />
          {supportsBrightness(draft.kind) && (
            <NumberField
              label={t`Brightness, %`}
              value={draft.brightnessPct}
              onChange={(brightnessPct: number | null) => set({ brightnessPct })}
              placeholder={String(follows.brightnessPct)}
              {...level}
              incrementLabel={t`One percent more`}
              decrementLabel={t`One percent less`}
              description={
                <>
                  {draft.kind === 'klipper_pin' && (
                    <span>{t`Only a pin that can dim has brightness.`}</span>
                  )}
                  {whiteOnly && (
                    <span>{t`This LED has only white light, so it has no colour.`}</span>
                  )}
                  <span>{emptyLine(brightnessFollows)}</span>
                </>
              }
            />
          )}
          {supportsColour(draft.kind) && !whiteOnly && (
            <Select
              label={t`Colour`}
              layout="stacked"
              value={colourChoice}
              onChange={(colour) => set({ colour: colour === FOLLOW ? FOLLOWS_COLOUR : colour })}
              options={colourOptions}
            />
          )}
        </FieldGroup>
      </Extras>
    </>
  );
}

/** The rarely changed part of a light's form, folded away when the form asks for it. */
function Extras({ fold, children }: { fold: { open: boolean } | undefined; children: ReactNode }) {
  if (fold === undefined) return <>{children}</>;
  return (
    <details open={fold.open} className="group flex flex-col gap-4">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-muted outline-brass-hi hover:text-text focus-visible:outline-2">
        <ChevronDown
          size={16}
          aria-hidden="true"
          className="transition-transform group-open:rotate-180"
        />
        <Trans>Cameras, delay, grace, who controls, level</Trans>
      </summary>
      <div className="flex flex-col gap-4">{children}</div>
    </details>
  );
}

/** The cameras a light shines for: the printer's own as checkboxes, or names typed in a list. */
function LightCameras({
  draft,
  cameras,
  onChange,
}: {
  draft: LightDraft;
  cameras: CameraChoice;
  onChange: (draft: LightDraft) => void;
}) {
  const { t } = useLingui();
  if (!cameras.picked) {
    return (
      <TextField
        label={t`Cameras it lights`}
        value={draft.camerasText}
        onChange={(camerasText) => onChange({ ...draft, camerasText })}
        description={t`Names as the printer calls its cameras, separated with commas. Empty means every camera.`}
      />
    );
  }
  // A camera the light names that the printer no longer has stays listed, so saving does not drop it.
  const shown = [
    ...cameras.names,
    ...draft.cameras.filter((name) => !cameras.names.includes(name)),
  ];
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0">
      <legend className="mb-1 p-0 font-semibold text-heading text-text">
        <Trans>Cameras it lights</Trans>
      </legend>
      {shown.length === 0 ? (
        <p className="m-0 text-meta text-muted">
          <Trans>The printer has no cameras. The light follows every camera it gets.</Trans>
        </p>
      ) : (
        shown.map((name) => (
          <Checkbox
            key={name}
            isSelected={draft.cameras.includes(name)}
            onChange={(on) =>
              onChange({
                ...draft,
                cameras: on
                  ? [...draft.cameras, name]
                  : draft.cameras.filter((camera) => camera !== name),
              })
            }
          >
            {name}
          </Checkbox>
        ))
      )}
      <p className="m-0 text-meta text-muted">
        <Trans>Empty means every camera.</Trans>
      </p>
    </fieldset>
  );
}
