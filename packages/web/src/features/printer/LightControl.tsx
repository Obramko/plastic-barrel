import {
  Automatic,
  Checkmark,
  ChevronDown,
  Light,
  LightFilled,
  Moon,
  WarningAlt,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import {
  Dialog,
  DialogTrigger,
  Label,
  Menu,
  MenuItem,
  Popover,
  Radio,
  RadioGroup,
  Slider,
  SliderOutput,
  SliderThumb,
  SliderTrack,
  Text,
} from 'react-aria-components';
import { errorMessage, type LightView, useApi } from '../../app/api.ts';
import { lightsKey, printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { COLOURS, type ColourId, colourOfHex, useColourNames } from './lightColours.ts';
import { lightReasonText, lightsOfCamera, lightsQuery } from './lights.ts';
import type { CameraLight } from './useCameraLight.ts';

type Mode = LightView['mode'];
type Level = NonNullable<LightView['level']>;

const DEFAULT_BRIGHTNESS_PCT = 100;

const MENU_ITEM =
  'flex min-h-11 cursor-pointer items-center gap-3 rounded-control px-3 text-text outline-none data-[focused]:bg-surface-hover data-[focused]:shadow-[inset_0_0_0_1px_var(--color-control-edge)]';

function colourId(level: Level | null): ColourId | null {
  return level === null ? null : colourOfHex(level.colour);
}

/** What changing a light sends: a mode, and for `on` a level when the person picked one. */
interface Change {
  light: LightView;
  mode: Mode;
  level?: Level;
}

/** The note under the camera's name: what the light is doing that the person did not ask for. */
export function LightNote({ light }: { light: CameraLight }) {
  const { state, note, reason } = light;
  return (
    // Always in the page, so a screen reader announces the note when it appears.
    <div role="status" className="basis-full">
      {note !== null && (
        <p className="m-0 flex flex-col gap-0.5 pb-2 text-meta">
          <StatusMark
            icon={state === 'not_responding' ? WarningAlt : state === 'idle' ? Moon : LightFilled}
            label={note}
            tone={state === 'not_responding' ? 'text-check' : 'text-text'}
            truncate={false}
          />
          {state === 'not_responding' && reason !== null && (
            <span className="text-muted">{reason}</span>
          )}
          {state === 'idle' && (
            <span className="text-muted">
              <Trans>Move the mouse or touch the screen to turn it on again.</Trans>
            </span>
          )}
        </p>
      )}
    </div>
  );
}

function BrightnessSlider({
  value,
  onCommit,
}: {
  value: number;
  /** Called when a drag or a key press ends, not on every step of it. */
  onCommit: (brightnessPct: number) => void;
}) {
  const { t } = useLingui();
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value;
  return (
    <Slider
      aria-label={t`Brightness`}
      minValue={1}
      maxValue={100}
      step={1}
      value={shown}
      onChange={(next) => setDraft(Array.isArray(next) ? (next[0] ?? 1) : next)}
      onChangeEnd={(done) => {
        onCommit(Array.isArray(done) ? (done[0] ?? 1) : done);
        setDraft(null);
      }}
      className="flex flex-col gap-0.5 px-3 pt-3"
    >
      <div className="flex items-baseline justify-between gap-3">
        <Label className="font-medium">
          <Trans>Brightness</Trans>
        </Label>
        <SliderOutput className="mono text-muted">
          {({ state }) => `${state.values[0]} %`}
        </SliderOutput>
      </div>
      <SliderTrack className="relative h-11 w-full">
        {({ state }) => (
          <>
            <div className="absolute top-5 h-1 w-full rounded-full border border-rule bg-field" />
            <div
              className="absolute top-5 h-1 rounded-full bg-brass"
              style={{ width: `${state.getThumbPercent(0) * 100}%` }}
            />
            <SliderThumb className="top-3 size-5 rounded-full border-2 border-ground bg-text outline-brass-hi data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2" />
          </>
        )}
      </SliderTrack>
    </Slider>
  );
}

function ColourChoice({
  value,
  onChoose,
}: {
  value: ColourId | null;
  onChoose: (colour: string | null) => void;
}) {
  const { t } = useLingui();
  const names = useColourNames();
  return (
    <RadioGroup
      aria-label={t`Colour`}
      value={value}
      orientation="horizontal"
      onChange={(next) => {
        const chosen = COLOURS.find((entry) => entry.id === next);
        if (chosen !== undefined) onChoose(chosen.hex);
      }}
      className="flex flex-col gap-0.5 px-3 pt-1 pb-2"
    >
      <div className="flex items-baseline justify-between gap-3">
        <span aria-hidden="true" className="font-medium">
          <Trans>Colour</Trans>
        </span>
        <span aria-hidden="true" className="text-muted">
          {value === null ? '' : names[value]}
        </span>
      </div>
      <div className="flex flex-wrap">
        {COLOURS.map((entry) => (
          <Radio
            key={entry.id}
            value={entry.id}
            aria-label={names[entry.id]}
            className="group inline-flex size-11 cursor-pointer items-center justify-center rounded-full outline-none data-[focus-visible]:outline-2 data-[focus-visible]:outline-brass-hi"
          >
            <span
              className="grid size-7 place-items-center rounded-full border border-control-edge group-data-[selected]:ring-2 group-data-[selected]:ring-text group-data-[selected]:ring-offset-2 group-data-[selected]:ring-offset-surface"
              style={{ background: entry.css }}
            >
              <Checkmark
                size={16}
                aria-hidden="true"
                className="hidden text-on-brass group-data-[selected]:block"
              />
            </span>
          </Radio>
        ))}
      </div>
    </RadioGroup>
  );
}

function LightSection({
  light,
  printerId,
  first,
  pending,
  onChange,
}: {
  light: LightView;
  printerId: string;
  first: boolean;
  /** The mode being set right now, shown at once instead of after the answer. */
  pending: Change | null;
  onChange: (change: Change) => void;
}) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const printers = useQuery(printersQuery(api)).data;
  const mode = pending?.light.id === light.id ? pending.mode : light.mode;
  // What is being sent, else the level set by hand, else the level the light burns at: an "on"
  // without a level burns at the settings' level, which only the last one knows.
  const level =
    (pending?.light.id === light.id ? pending.level : undefined) ??
    light.level ??
    light.actualLevel;

  // A shared light says who else it shines for; names the page does not know are left out.
  const others = light.printerIds.filter((id) => id !== printerId);
  const names = others.flatMap((id) => {
    const name = printers?.find((candidate) => candidate.id === id)?.name;
    return name === undefined ? [] : [name];
  });
  const list = new Intl.ListFormat(i18n.locale, { style: 'long', type: 'conjunction' }).format(
    names,
  );
  const sharedWith =
    !light.shared || others.length === 0
      ? null
      : names.length === 0
        ? t`Shared with other printers`
        : t`Shared with ${list}`;

  const options: { id: Mode; label: string; line: string; icon: typeof Light }[] = [
    { id: 'auto', label: t`Auto`, line: t`Follows who is looking`, icon: Automatic },
    { id: 'on', label: t`On`, line: t`Stays on until you change it`, icon: LightFilled },
    { id: 'off', label: t`Off`, line: t`Stays off until you change it`, icon: Light },
  ];

  return (
    <section aria-label={light.name} className={first ? '' : 'mt-1 border-rule border-t pt-1'}>
      <header className="flex flex-col gap-0.5 px-3 py-2">
        <h3 className="m-0 font-medium text-body">{light.name}</h3>
        {sharedWith !== null && <p className="m-0 text-meta text-muted">{sharedWith}</p>}
        {light.health !== 'ok' && (
          <>
            <StatusMark
              icon={WarningAlt}
              label={t`Light not responding`}
              tone="text-check"
              truncate={false}
              className="text-meta"
            />
            <p className="m-0 text-meta text-muted">{lightReasonText(light.reason, i18n)}</p>
          </>
        )}
      </header>
      <Menu
        aria-label={light.name}
        autoFocus={first}
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={[mode]}
        // The menu stays open after a choice: in on, the sliders appear in it.
        onClose={() => {}}
        onSelectionChange={(keys) => {
          if (keys === 'all') return;
          const chosen = options.find((option) => keys.has(option.id));
          if (chosen !== undefined && chosen.id !== mode) onChange({ light, mode: chosen.id });
        }}
        className="outline-none"
      >
        {options.map((option) => (
          <MenuItem key={option.id} id={option.id} textValue={option.label} className={MENU_ITEM}>
            {({ isSelected }) => (
              <>
                <option.icon size={16} aria-hidden="true" className="shrink-0 text-muted" />
                <span className="flex min-w-0 grow flex-col">
                  <Text slot="label" className="font-medium">
                    {option.label}
                  </Text>
                  <Text slot="description" className="text-meta text-muted">
                    {option.line}
                  </Text>
                </span>
                {isSelected && <Checkmark size={16} aria-hidden="true" className="text-muted" />}
              </>
            )}
          </MenuItem>
        ))}
      </Menu>
      {mode === 'on' && light.supportsBrightness && (
        <BrightnessSlider
          value={level?.brightnessPct ?? DEFAULT_BRIGHTNESS_PCT}
          onCommit={(brightnessPct) =>
            onChange({
              light,
              mode: 'on',
              level: { brightnessPct, colour: level?.colour ?? null },
            })
          }
        />
      )}
      {mode === 'on' && light.supportsColour && (
        <ColourChoice
          value={colourId(level)}
          onChoose={(colour) =>
            onChange({
              light,
              mode: 'on',
              level: { brightnessPct: level?.brightnessPct ?? DEFAULT_BRIGHTNESS_PCT, colour },
            })
          }
        />
      )}
    </section>
  );
}

export interface LightControlProps {
  printerId: string;
  /** The camera's name, as the printer gives it. */
  camera: string;
}

/**
 * The quiet "Light" button by a camera's name (camera light spec, section 5). It opens a menu of the
 * camera's lights, each with auto, on and off, and in on a brightness slider and a colour choice
 * where the light has them. The controls stay behind the menu so nobody leaves a light on by
 * accident. Shown only to people with `lights.control` and only where some light shines for the
 * camera; everyone else sees just the notes (`LightNote`).
 */
export function LightControl({ printerId, camera }: LightControlProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const lights = useQuery(lightsQuery(api, printerId)).data;
  const [error, setError] = useState<string | null>(null);
  /** The number of the latest change; an answer to an older one is not shown. */
  const latest = useRef(0);

  const mutation = useMutation({
    mutationFn: async (change: Change) => {
      const { data, error: failure } = await api.PUT('/api/lights/{id}/mode', {
        params: { path: { id: change.light.id } },
        body:
          change.level === undefined
            ? { mode: change.mode }
            : { mode: change.mode, level: change.level },
      });
      if (data === undefined) {
        throw new Error(errorMessage(failure) ?? t`The light did not change. Try again.`);
      }
      return data;
    },
    onMutate: async (change) => {
      latest.current += 1;
      const number = latest.current;
      setError(null);
      // A list asked for before this change would bring the old level back once it lands.
      await Promise.all(
        printersOf(change).map((id) => queryClient.cancelQueries({ queryKey: lightsKey(id) })),
      );
      return { number };
    },
    onSuccess: (answer, change, context) => {
      if (context?.number !== latest.current) return;
      // The answer goes into the lists at once, so the old level does not show between the
      // answer and the next read of the lists.
      for (const id of printersOf(change)) {
        queryClient.setQueryData<LightView[]>(lightsKey(id), (list) =>
          list?.map((entry) => (entry.id === answer.id ? answer : entry)),
        );
      }
    },
    onError: (failure) => setError(failure.message),
    onSettled: (_data, _failure, change) => {
      for (const id of printersOf(change)) {
        void queryClient.invalidateQueries({ queryKey: lightsKey(id) });
      }
    },
  });

  function printersOf(change: Change): string[] {
    return [...new Set([printerId, ...change.light.printerIds])];
  }

  const own = lights === undefined ? [] : lightsOfCamera(lights, camera);
  if (me == null || !can(me, 'lights.control') || own.length === 0) return null;
  const pending = mutation.isPending ? (mutation.variables ?? null) : null;

  return (
    <DialogTrigger>
      <Button variant="quiet" aria-label={t`Light: ${camera}`}>
        <Light size={16} aria-hidden="true" />
        <Trans>Light</Trans>
        <ChevronDown size={16} aria-hidden="true" />
      </Button>
      <Popover
        placement="bottom end"
        className="surface w-80 max-w-[calc(100vw-2rem)] p-1 shadow-surface"
      >
        <Dialog aria-label={t`Light of ${camera}`} className="outline-none">
          {own.map((light, index) => (
            <LightSection
              key={light.id}
              light={light}
              printerId={printerId}
              first={index === 0}
              pending={pending}
              onChange={(change) => mutation.mutate(change)}
            />
          ))}
          {error !== null && (
            <p role="alert" className="m-0 px-3 py-2 text-err text-meta">
              {error}
            </p>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
