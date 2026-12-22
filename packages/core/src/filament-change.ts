import type { ControlVia, sensorReading } from './printer.ts';

/** What the switched-on sensors of the head read; null when they say nothing. */
type Sensed = ReturnType<typeof sensorReading>;

/**
 * Where a filament change stands (filament change design, "The steps"). In `unload`, `load` and
 * `feed` the printer works; in `pull`, `insert` and `look` a person has to act; `done` waits for
 * the spool to be written down and for what comes next.
 */
export const CHANGE_STEPS = ['unload', 'pull', 'insert', 'load', 'look', 'feed', 'done'] as const;
export type ChangeStep = (typeof CHANGE_STEPS)[number];

/** What a person presses in a filament change. */
export const CHANGE_PRESSES = ['pulled', 'unload', 'load', 'clean', 'feed', 'retry'] as const;
export type ChangePress = (typeof CHANGE_PRESSES)[number];

/** The spool to put in, as the farm's Spoolman described it when it was chosen. */
export interface ChangeSpool {
  id: string;
  filamentId: string;
  filamentName: string | null;
  vendor: string | null;
  material: string;
  /** `#rrggbb`; null when Spoolman has none. */
  colourHex: string | null;
  multiColourHexes: string[] | null;
  multiColourKind: 'coaxial' | 'longitudinal' | null;
  /** The spool's comment in Spoolman; null without one. */
  comment: string | null;
}

/** A filament change under way on a printer. */
export interface FilamentChange {
  printerId: string;
  /** The head whose filament changes, from 0. */
  tool: number;
  step: ChangeStep;
  /** Why the printer's last work of this change failed; null while it works or did it. */
  failure: string | null;
  /** How many times the new filament was put in, this one included. */
  attempt: number;
  /** The nozzle temperature it unloads, loads and feeds at, in °C. */
  tempC: number;
  /** The nozzle's target before the change, to go back to in a pause; 0 when it was off. */
  foundC: number;
  /** Whether a paused print waits behind the change. */
  inPause: boolean;
  /** Whether the printer was in auto when the change began. */
  fromAuto: boolean;
  /** The spool chosen; null until one is. */
  spool: ChangeSpool | null;
  /** The printer to take that spool from; null when it is on none. */
  takeFromPrinterId: string | null;
  /** Whether the farm wrote down what is on the printer now. */
  recorded: boolean;
  /** Whether a person or the sensor said the old filament is out. */
  oldOut: boolean;
  /** Whether the head's sensor read filament as the person was asked to pull it out. */
  sensorLoaded: boolean;
  /** Whether the farm switched the nozzle off because nobody acted. */
  heatOff: boolean;
  startedAt: Date;
  startedBy: { userId: string | null; name: string | null; via: ControlVia };
  /** When someone last acted, or the printer last finished its work. */
  actedAt: Date;
  /** Set while a person's stop waits for the printer to finish what it does; not stored. */
  stopping?: true;
}

/** The nozzle goes off after this long in which nobody acted (rule 3). */
export const CHANGE_IDLE_MS = 15 * 60_000;

const WORKS: ReadonlySet<ChangeStep> = new Set(['unload', 'load', 'feed']);

/** Whether the printer works on the change now, so nobody has to act. */
export function changeWorks(change: Pick<FilamentChange, 'step' | 'failure'>): boolean {
  return WORKS.has(change.step) && change.failure === null;
}

/** Where each press leads from the steps that take it. A step of the printer takes one once it failed. */
const PRESSES: Readonly<Record<ChangeStep, Partial<Record<ChangePress, ChangeStep>>>> = {
  unload: { unload: 'unload', pulled: 'insert' },
  pull: { pulled: 'insert', unload: 'unload' },
  insert: { load: 'load', unload: 'unload' },
  load: { load: 'load', retry: 'insert', unload: 'unload' },
  look: { clean: 'done', feed: 'feed', retry: 'insert' },
  feed: {},
  done: {},
};

/**
 * The change after a press, or null when the step does not take it: the press belongs to another
 * step, or the printer still works.
 */
export function pressChange(
  change: FilamentChange,
  press: ChangePress,
  at: Date,
): FilamentChange | null {
  const step = PRESSES[change.step][press];
  if (step === undefined || changeWorks(change)) return null;
  return {
    ...change,
    step,
    failure: null,
    attempt: press === 'retry' ? change.attempt + 1 : change.attempt,
    oldOut: change.oldOut || press === 'pulled',
    heatOff: WORKS.has(step) ? false : change.heatOff,
    actedAt: at,
  };
}

/** The change once the printer did its work; `sensor` is what the head's sensor reads then. */
export function changeWorked(change: FilamentChange, sensor: Sensed, at: Date): FilamentChange {
  if (!changeWorks(change)) return change;
  return change.step === 'unload'
    ? { ...change, step: 'pull', sensorLoaded: sensor === 'loaded', actedAt: at }
    : { ...change, step: 'look', actedAt: at };
}

/**
 * The change once the printer's work failed with `failure`. A failed unload or load stays on its
 * step; filament that did not feed further is looked at again.
 */
export function changeFailed(change: FilamentChange, failure: string, at: Date): FilamentChange {
  if (!changeWorks(change)) return change;
  return { ...change, step: change.step === 'feed' ? 'look' : change.step, failure, actedAt: at };
}

/**
 * The change after a reading of the head's sensor. It moves on only the step that asks to pull the
 * old filament out, once filament the sensor read when that step began is gone. Anywhere else, and
 * for a sensor that is off or never read filament, the person says it.
 */
export function changeSensed(change: FilamentChange, sensor: Sensed, at: Date): FilamentChange {
  if (change.step !== 'pull' || !change.sensorLoaded || sensor !== 'none') return change;
  return { ...change, step: 'insert', oldOut: true, actedAt: at };
}

/** Whether the nozzle has been hot for a person who does not come. */
export function changeLeftHot(change: FilamentChange, now: Date): boolean {
  if (change.heatOff || changeWorks(change)) return false;
  return now.getTime() - change.actedAt.getTime() >= CHANGE_IDLE_MS;
}

/** Whether a change that stops here leaves the printer with no filament the farm knows of. */
export function leavesEmpty(change: FilamentChange): boolean {
  return !change.inPause && change.oldOut && !change.recorded;
}
