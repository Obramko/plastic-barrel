import { addDays, localDate } from '../../local-time.ts';
import { clockAt } from '../../queue-conditions-text.ts';
import type { AccessPart } from '../parts.ts';
import { wordScores } from '../sections.ts';

/** What every fact text needs besides its data. */
export interface FactContext {
  now: Date;
  /** The zone of the person's clock: every time is written as they read it. */
  timeZone: string;
  /** Words of the question: a list too long to send whole keeps the lines that hold them. */
  search: string;
  /** Takes what must not leave the farm out of a printer's own words; they stay as they are without it. */
  clean?: (words: string) => string;
  /** Takes the same out of a free note a person wrote; notes stay as they are without it. */
  note?: (words: string) => string;
  /** The parts the reader is not to see; unset, nothing is left out. */
  hides?: ReadonlySet<AccessPart>;
}

/** Whether the reader is not to see the part. */
export function hidden(ctx: FactContext, part: AccessPart): boolean {
  return ctx.hides?.has(part) === true;
}

/** ", by tom", with `before` in front; nothing without a name or when people are left out. */
export function by(name: string | null, ctx: FactContext, before = ', by '): string {
  return name === null || hidden(ctx, 'people') ? '' : `${before}${name}`;
}

/** Who started a print: a login, "a person" when people are left out, the scheduler, or nobody known. */
export function starter(
  run: { startedByName: string | null; source: string },
  ctx: FactContext,
): string | null {
  if (run.startedByName !== null) return hidden(ctx, 'people') ? 'a person' : run.startedByName;
  return run.source === 'manager' ? 'the scheduler' : null;
}

/** A free note on one line, cleaned when the reader is outside the farm. */
export function noteLine(note: string, ctx: FactContext): string {
  return line(ctx.note?.(note) ?? note);
}

/** Characters of one fact text. */
export const FACTS_MAX = 12_000;

const MIN_MS = 60_000;

/** How a print ended, in words. */
export const OUTCOMES: Record<string, string> = {
  complete: 'finished',
  cancelled: 'cancelled',
  error: 'failed',
};

/** "45 min", "2 h 10 min", "3 days 4 h". */
export function lasting(ms: number): string {
  const minutes = Math.round(ms / MIN_MS);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days} days` : `${days} days ${hours % 24} h`;
}

/** "today", "tomorrow", "yesterday" or "Fri 25 Dec". */
export function dayOf(at: Date, { now, timeZone }: FactContext): string {
  const date = localDate(at, timeZone);
  const today = localDate(now, timeZone);
  if (date === today) return 'today';
  if (date === addDays(today, 1)) return 'tomorrow';
  if (date === addDays(today, -1)) return 'yesterday';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
    .format(at)
    .replace(',', '');
}

/** "today 18:40": a moment without how far it is. */
export function moment(at: Date | string, ctx: FactContext): string {
  const date = new Date(at);
  return `${dayOf(date, ctx)} ${clockAt(date, ctx.timeZone)}`;
}

/** "today 18:40 (in 2 h 10 min)", "yesterday 09:00 (1 day ago)": the model must not count itself. */
export function when(at: Date | string, ctx: FactContext): string {
  const ms = new Date(at).getTime() - ctx.now.getTime();
  const far = lasting(Math.abs(ms));
  return `${moment(at, ctx)} (${ms >= 0 ? `in ${far}` : `${far} ago`})`;
}

/** "640 g", "3.4 kg (3400 g)": both units, so that neither has to be worked out. */
export function weight(grams: number): string {
  const whole = Math.round(grams);
  return whole < 1000 ? `${whole} g` : `${Number((whole / 1000).toFixed(1))} kg (${whole} g)`;
}

/** A text people or a printer wrote, on one line and not endless. */
export function line(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * `head` and as many of `lines` as fit, in their order. When they do not all fit, those that hold the
 * question's words are kept first, the rarest words before all, and the text ends with how many are
 * left out.
 */
export function cutLines(
  head: readonly string[],
  lines: readonly string[],
  search: string,
  max = FACTS_MAX,
): string {
  const whole = [...head, ...lines].join('\n');
  if (whole.length <= max) return whole;
  const scores = wordScores(lines, search);
  const wanted = lines
    .map((text, at) => ({ text, at, score: scores[at] ?? 0 }))
    .sort((a, b) => b.score - a.score);
  const kept: typeof wanted = [];
  let length = head.join('\n').length + 40;
  for (const one of wanted) {
    if (length + one.text.length + 1 > max) break;
    kept.push(one);
    length += one.text.length + 1;
  }
  return [
    ...head,
    ...kept.sort((a, b) => a.at - b.at).map(({ text }) => text),
    `(and ${lines.length - kept.length} more that are not listed)`,
  ].join('\n');
}
