import { inRussian } from '../ai/no-russian.ts';
import type { ActionName } from './actions.ts';
import { type Named, saysWords } from './names.ts';

/** How many things one action may name. */
export const THINGS_MAX = 20;
/** How many names a model may offer for one thing, and how long a name or the words may be. */
const NAMES_MAX = 20;
const WORDS_MAX = 200;
const COUNT_MAX = 1_000_000;
/** The highest head a route takes. */
const TOOL_MAX = 15;

/** Work to pause or resume; with `queue`, only the part's row in that queue. */
export interface WorkThing {
  what: Named;
  queue: Named | null;
}

/** An action in a person's words, before the farm looks up what they stand for. */
export type Draft =
  | {
      action: 'add_to_queue';
      part: Named | null;
      plate: Named | null;
      count: number | null;
      queue: Named | null;
      printer: Named | null;
      location: Named | null;
      order: Named | null;
      colour: Named | null;
      material: Named | null;
    }
  | { action: 'pause_print' | 'resume_print' | 'cancel_print'; printers: Named[] }
  /** `until` is a local day, "YYYY-MM-DD", or a local time, "YYYY-MM-DDTHH:MM". */
  | { action: 'pause_work'; things: WorkThing[]; until: string | null }
  | { action: 'resume_work'; things: WorkThing[] }
  | {
      action: 'set_parts_made';
      part: Named;
      count: number;
      mode: 'set' | 'add';
      order: Named | null;
    }
  /** `tool` is a head of the printer, from 0; `spool` is the number of a spool. */
  | {
      action: 'set_spool';
      printer: Named | null;
      tool: number | null;
      filament: Named | null;
      spool: number | null;
    }
  | { action: 'load_filament' | 'unload_filament'; printer: Named | null; tool: number | null };

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A named thing; a small model often gives the bare name. Null for none. */
function namedIn(value: unknown): Named | null {
  const { words, names } = isFields(value) ? value : { words: value, names: [] };
  const strings = (Array.isArray(names) ? names : [])
    .filter((name): name is string => typeof name === 'string' && name.trim() !== '')
    .slice(0, NAMES_MAX)
    .map((name) => name.trim().slice(0, WORDS_MAX));
  const said = typeof words === 'string' ? words.trim().slice(0, WORDS_MAX) : '';
  if (said === '' && strings.length === 0) return null;
  return { words: said, names: strings };
}

/** A whole number of `least` or more; null for none, undefined for something else. */
function countIn(value: unknown, least: number): number | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  const count =
    typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (typeof count !== 'number' || !Number.isInteger(count)) return undefined;
  return count >= least && count <= COUNT_MAX ? count : undefined;
}

/** A head, also as "T1"; null for none, undefined for something else. */
function toolIn(value: unknown): number | null | undefined {
  const tool = countIn(typeof value === 'string' ? value.trim().replace(/^t/i, '') : value, 0);
  return tool != null && tool > TOOL_MAX ? undefined : tool;
}

/** A list of one to `THINGS_MAX` things, each readable; null otherwise. */
function listIn<T>(value: unknown, read: (entry: unknown) => T | null): T[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > THINGS_MAX) return null;
  const list = value.map(read);
  return list.some((entry) => entry === null) ? null : (list as T[]);
}

function thingIn(value: unknown): WorkThing | null {
  if (!isFields(value)) return null;
  const what = namedIn(value.what);
  if (what === null) return null;
  const queue = namedIn(value.queue);
  // A model may name the queue it pauses as the thing and as the place of the thing.
  const twice = queue?.names.some((name) => what.names.includes(name)) === true;
  return { what, queue: twice ? null : queue };
}

/** A real local day or time in the form a draft has; null for none, undefined for something else. */
function untilIn(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const parts = /^(\d{4}-\d{2}-\d{2})(?:T([01]\d|2[0-3]):[0-5]\d)?$/.exec(value);
  if (parts === null) return undefined;
  const day = parts[1] as string;
  const read = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(read.getTime()) && read.toISOString().startsWith(day) ? value : undefined;
}

/** Reads the input a model gave an action; null when it does not make one. */
export function readDraft(action: ActionName, input: unknown): Draft | null {
  if (!isFields(input)) return null;
  switch (action) {
    case 'pause_print':
    case 'resume_print':
    case 'cancel_print': {
      const printers = listIn(input.printers, namedIn);
      return printers === null ? null : { action, printers };
    }
    case 'pause_work': {
      const things = listIn(input.things, thingIn);
      const until = untilIn(input.until);
      return things === null || until === undefined ? null : { action, things, until };
    }
    case 'resume_work': {
      const things = listIn(input.things, thingIn);
      return things === null ? null : { action, things };
    }
    case 'set_parts_made': {
      const part = namedIn(input.part);
      const count = countIn(input.count, 0);
      if (part === null || count === undefined || count === null) return null;
      const mode = input.mode === 'add' ? 'add' : 'set';
      return { action, part, count, mode, order: namedIn(input.order) };
    }
    case 'set_spool': {
      const tool = toolIn(input.tool);
      const spool = countIn(input.spool, 1);
      if (tool === undefined || spool === undefined) return null;
      const filament = namedIn(input.filament);
      return { action, printer: namedIn(input.printer), tool, filament, spool };
    }
    case 'load_filament':
    case 'unload_filament': {
      const tool = toolIn(input.tool);
      return tool === undefined ? null : { action, printer: namedIn(input.printer), tool };
    }
    default: {
      const part = namedIn(input.part);
      const plate = namedIn(input.plate);
      const count = countIn(input.count, 1);
      if ((part === null && plate === null) || count === undefined) return null;
      return {
        action,
        part,
        plate,
        count,
        queue: namedIn(input.queue),
        printer: namedIn(input.printer),
        location: namedIn(input.location),
        order: namedIn(input.order),
        colour: namedIn(input.colour),
        material: namedIn(input.material),
      };
    }
  }
}

/**
 * The draft with only the person's own words as `words`: a model may put its own there, and a chat
 * quotes them. Null when nothing is left of a thing it named.
 */
export function withOwnWords(draft: Draft, said: string): Draft | null {
  let lost = false;
  const own = (named: Named): Named => {
    if (named.words === '' || saysWords(said, named.words)) return named;
    const names = named.names.length > 0 ? named.names : [named.words];
    const kept = names.filter((name) => !inRussian(name));
    if (kept.length === 0) lost = true;
    return { words: '', names: kept };
  };
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (!isFields(value)) return value;
    if ('words' in value && 'names' in value) return own(value as unknown as Named);
    return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, walk(one)]));
  };
  const read = walk(draft) as Draft;
  return lost ? null : read;
}
