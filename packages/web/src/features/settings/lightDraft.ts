import type { LightControl } from '@plastic-barrel/core';
import { KIND_PARAMS, type LightKind, type LightTuning } from '../../app/lightDescriptors.ts';

/** What a light with no value of its own follows: the printer's settings, or the farm's for a shared light. */
export interface LightDefaults {
  onDelayS: number;
  offGraceS: number;
  control: LightControl;
  brightnessPct: number;
  /** `#rrggbb`; `#ffffff` is white. */
  colour: string;
}

/** The colour choice that follows the settings. */
export const FOLLOWS_COLOUR = '';
/** The colour choice for white, which the API stores as no colour at all. */
export const WHITE = 'white';

/** A light as a form edits it. */
export interface LightDraft {
  name: string;
  kind: LightKind;
  /** Only the keys of the kind. */
  params: Record<string, string>;
  /** The cameras picked from the printer's own; empty for every camera. */
  cameras: string[];
  /** The cameras typed as names, where the printer is not known; empty for every camera. */
  camerasText: string;
  /** The values the light carries itself; null follows the settings. */
  onDelayS: number | null;
  offGraceS: number | null;
  control: LightControl | null;
  brightnessPct: number | null;
  /** `''` follows the settings, `'white'` is white, anything else is `#rrggbb`. */
  colour: string;
}

export function emptyParams(kind: LightKind): Record<string, string> {
  return Object.fromEntries(KIND_PARAMS[kind].map((key) => [key, '']));
}

export function newDraft(kind: LightKind = 'klipper_pin'): LightDraft {
  return {
    name: '',
    kind,
    params: emptyParams(kind),
    cameras: [],
    camerasText: '',
    onDelayS: null,
    offGraceS: null,
    control: null,
    brightnessPct: null,
    colour: FOLLOWS_COLOUR,
  };
}

/** A new kind starts with empty fields of its own: what was typed for another kind means nothing here. */
export function withKind(draft: LightDraft, kind: LightKind): LightDraft {
  if (kind === draft.kind) return draft;
  return { ...draft, kind, params: emptyParams(kind) };
}

/** Whether a kind can be dimmed; a pin only when it is PWM, which the form says. */
export function supportsBrightness(kind: LightKind): boolean {
  return kind !== 'klipper_macro' && kind !== 'moonraker_power';
}

/** Whether a kind has a colour; Moonraker's WLED call has none. */
export function supportsColour(kind: LightKind): boolean {
  return kind === 'klipper_led' || kind === 'wled_http';
}

export interface DraftSource {
  name: string;
  kind: LightKind;
  params: Record<string, string>;
  cameras: string[];
  tuning: LightTuning;
}

export function draftOf(light: DraftSource): LightDraft {
  const { tuning } = light;
  return {
    name: light.name,
    kind: light.kind,
    params: { ...emptyParams(light.kind), ...light.params },
    cameras: [...light.cameras],
    camerasText: light.cameras.join(', '),
    onDelayS: tuning.onDelayS ?? null,
    offGraceS: tuning.offGraceS ?? null,
    control: tuning.control ?? null,
    brightnessPct: tuning.level?.brightnessPct ?? null,
    colour:
      tuning.level === undefined
        ? FOLLOWS_COLOUR
        : tuning.level.colour === null
          ? WHITE
          : tuning.level.colour.toLowerCase(),
  };
}

/** The names in "Frame camera, Toolhead camera", each once. */
export function splitNames(text: string): string[] {
  return [
    ...new Set(
      text
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name !== ''),
    ),
  ];
}

/** The cameras a draft names: the ones picked, or the ones typed. */
export function camerasOf(draft: LightDraft, picked: boolean): string[] {
  return picked ? draft.cameras : splitNames(draft.camerasText);
}

/**
 * What the light carries itself, for the API. A level holds brightness and colour together, so
 * setting one takes the other from what the light follows.
 */
export function tuningOf(draft: LightDraft, follows: LightDefaults): LightTuning {
  const tuning: LightTuning = {};
  if (draft.onDelayS !== null) tuning.onDelayS = draft.onDelayS;
  if (draft.offGraceS !== null) tuning.offGraceS = draft.offGraceS;
  if (draft.control !== null) tuning.control = draft.control;
  const brightness = supportsBrightness(draft.kind) ? draft.brightnessPct : null;
  const colour =
    supportsColour(draft.kind) && draft.colour !== FOLLOWS_COLOUR ? draft.colour : null;
  if (brightness !== null || colour !== null) {
    const followed = follows.colour.toLowerCase() === '#ffffff' ? null : follows.colour;
    tuning.level = {
      brightnessPct: brightness ?? follows.brightnessPct,
      colour: colour === null ? followed : colour === WHITE ? null : colour,
    };
  }
  return tuning;
}

/** The pattern the API holds a light's name to. */
const NAME_PATTERN = /^[A-Za-z0-9 _.-]{1,40}$/;

export interface DraftProblems {
  name: 'empty' | 'pattern' | 'taken' | null;
  /** The params left empty. */
  params: string[];
}

/** What is wrong with a draft before the server is asked; nothing when both parts are empty. */
export function problemsOf(draft: LightDraft): DraftProblems {
  const name = draft.name.trim();
  return {
    name: name === '' ? 'empty' : NAME_PATTERN.test(name) ? null : 'pattern',
    params: KIND_PARAMS[draft.kind].filter((key) => (draft.params[key] ?? '').trim() === ''),
  };
}

export function hasProblems(problems: DraftProblems): boolean {
  return problems.name !== null || problems.params.length > 0;
}

/** The params of a draft, trimmed, for the API. */
export function paramsOf(draft: LightDraft): Record<string, string> {
  return Object.fromEntries(
    KIND_PARAMS[draft.kind].map((key) => [key, (draft.params[key] ?? '').trim()]),
  );
}

/** The light values a settings answer holds for a level: what applies there, which a light with no value of its own follows. */
interface LevelValues {
  lightOnDelayS: { value: number };
  lightOffGraceS: { value: number };
  lightControl: { value: LightControl };
  lightBrightnessPct: { value: number };
  lightColour: { value: string };
}

export function followsOf(levels: LevelValues): LightDefaults {
  return {
    onDelayS: levels.lightOnDelayS.value,
    offGraceS: levels.lightOffGraceS.value,
    control: levels.lightControl.value,
    brightnessPct: levels.lightBrightnessPct.value,
    colour: levels.lightColour.value,
  };
}
