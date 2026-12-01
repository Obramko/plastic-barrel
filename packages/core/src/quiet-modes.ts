import type { Interval, WeeklyStretch } from './local-time.ts';
import type { ChatChannel, ChatShelf } from './notification-delivery.ts';
import { type QuietHours, type QuietWindow, quietStretches, ringsInQuiet } from './quiet-hours.ts';

/**
 * What a shelf does inside quiet hours (release spec 5.5): goes out as by day, goes out without a
 * sound, or waits for the morning report.
 */
export type QuietMode = 'as_day' | 'silent' | 'report';

export const QUIET_MODES: readonly QuietMode[] = ['as_day', 'silent', 'report'];

/** The mode of each chat shelf inside quiet hours. */
export type QuietModes = Record<ChatShelf, QuietMode>;

/** What quiet hours did before modes: every shelf without a sound (spec 4.8.3a). */
export const DEFAULT_QUIET_MODES: Readonly<QuietModes> = {
  now: 'silent',
  visit: 'silent',
  dispatcher: 'silent',
};

/** The two reports of quiet hours: at the start of a quiet stretch and at its end. */
export type ReportKind = 'evening' | 'morning';

export const REPORT_KINDS: readonly ReportKind[] = ['evening', 'morning'];

/** The channels each report goes to for a person; none by default. */
export type ReportChannels = Record<ReportKind, ChatChannel[]>;

export const NO_REPORTS: Readonly<ReportChannels> = { evening: [], morning: [] };

/** The modes with a default for each shelf left out or not a mode. */
export function quietModesOf(stored: unknown): QuietModes {
  const own = (stored ?? {}) as Partial<Record<string, unknown>>;
  const modes = { ...DEFAULT_QUIET_MODES };
  for (const shelf of Object.keys(modes) as ChatShelf[]) {
    const mode = own[shelf];
    if ((QUIET_MODES as readonly unknown[]).includes(mode)) modes[shelf] = mode as QuietMode;
  }
  return modes;
}

/**
 * How a notification goes out to a chat at a moment of its quiet hours: `day` when the chat is not
 * quiet or the shelf goes as by day (it then rings through, if it rings by day), `ring` for danger to
 * the hardware the chat lets ring, `silent`, or `report` for one that waits for the morning report.
 * A notification with no chat shelf, from a server before routes, is silent, as before modes.
 */
export function quietSound(
  quiet: { inStretch: boolean; modes: QuietModes; dangerRings: boolean },
  notification: { kind: string; reason: string | null; shelf: string | null | undefined },
): 'day' | 'ring' | 'silent' | 'report' {
  if (!quiet.inStretch) return 'day';
  if (quiet.dangerRings && ringsInQuiet(notification.kind, notification.reason)) return 'ring';
  const shelf = notification.shelf as ChatShelf;
  const mode = quiet.modes[shelf] ?? 'silent';
  return mode === 'as_day' ? 'day' : mode;
}

/** A report due at a moment: the evening one at the start of a quiet stretch, the morning one at its end. */
export interface ReportMoment {
  kind: ReportKind;
  at: Date;
  /** The quiet stretch the report opens or closes. */
  stretch: Interval;
}

/**
 * The reports due within `from`..`to` for a week of quiet windows read in `zone`: each stretch's
 * evening report at its start and morning report at its end, in local time, so a night when the
 * clocks change still has one of each. The one-off "do not disturb" stretch has none.
 */
export function reportMoments(
  weekly: readonly QuietWindow[],
  zone: string,
  from: Date,
  to: Date,
  kinds: readonly ReportKind[] = REPORT_KINDS,
): ReportMoment[] {
  const DAY_MS = 86_400_000;
  const hours: QuietHours = { weekly: [...weekly], until: null, dangerRings: true };
  const stretches = quietStretches(
    hours,
    zone,
    new Date(from.getTime() - DAY_MS),
    new Date(to.getTime() + DAY_MS),
  );
  const moments: ReportMoment[] = [];
  for (const stretch of stretches) {
    if (kinds.includes('evening') && stretch.from >= from && stretch.from < to) {
      moments.push({ kind: 'evening', at: stretch.from, stretch });
    }
    if (kinds.includes('morning') && stretch.to >= from && stretch.to < to) {
      moments.push({ kind: 'morning', at: stretch.to, stretch });
    }
  }
  return moments.sort((a, b) => a.at.getTime() - b.at.getTime());
}

const MINUTES_PER_DAY = 1440;

function minutes(hhmm: string): number {
  const [hours = 0, mins = 0] = hhmm.split(':').map(Number);
  return hours * 60 + mins;
}

function hhmm(total: number): string {
  const wrapped = ((total % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}`;
}

/**
 * Quiet hours from a location's staffed hours (release spec 5.4): on each staffed weekday, from
 * when its last stretch ends until the next staffed weekday's first stretch starts; when that is
 * more than a day away, until the same day's first start the next morning. A weekday without staff
 * gets no window of its own.
 */
export function quietFromStaffed(staffed: readonly WeeklyStretch[]): QuietWindow[] {
  const byDay = new Map<number, Array<{ start: number; end: number }>>();
  for (const stretch of staffed) {
    const start = minutes(stretch.from);
    let end = minutes(stretch.to);
    if (end <= start) end += MINUTES_PER_DAY;
    const list = byDay.get(stretch.day) ?? [];
    list.push({ start, end });
    byDay.set(stretch.day, list);
  }
  const windows: QuietWindow[] = [];
  for (let day = 1; day <= 7; day++) {
    const today = byDay.get(day);
    if (today === undefined) continue;
    const end = Math.max(...today.map((stretch) => stretch.end));
    const nextDay = (day % 7) + 1;
    const tomorrow = byDay.get(nextDay);
    const firstStart = Math.min(...(tomorrow ?? today).map((stretch) => stretch.start));
    // A stretch past midnight leaves no gap before the next day's start.
    if (end >= MINUTES_PER_DAY + firstStart) continue;
    windows.push({ day: day as QuietWindow['day'], from: hhmm(end), to: hhmm(firstStart) });
  }
  return windows;
}

/** A printer as a report sees it. */
export interface ReportPrinter {
  id: string;
  name: string;
  state: string;
  locationId: string;
  needsCheck: boolean;
  endsAt: Date | null;
}

/** The evening report (release spec 5.5): what prints through the night, what stands, what is free. */
export interface EveningReport {
  kind: 'evening';
  /** When the quiet stretch ends. */
  morningAt: Date;
  /** Prints that run past the morning. */
  through: Array<{ name: string; endsAt: Date | null }>;
  /** Prints that finish before the morning and stand until then. */
  beforeMorning: Array<{ name: string; endsAt: Date }>;
  /** Printers that are free with nothing to do. */
  free: string[];
}

const PRINTING = new Set(['heating', 'printing', 'paused']);

/** The evening report of a quiet stretch ending at `morningAt`, from the printers as they are now. */
export function eveningReport(printers: readonly ReportPrinter[], morningAt: Date): EveningReport {
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const printing = printers.filter((printer) => PRINTING.has(printer.state));
  return {
    kind: 'evening',
    morningAt,
    through: printing
      .filter((printer) => printer.endsAt === null || printer.endsAt >= morningAt)
      .map((printer) => ({ name: printer.name, endsAt: printer.endsAt }))
      .sort(byName),
    beforeMorning: printing
      .flatMap((printer) =>
        printer.endsAt !== null && printer.endsAt < morningAt
          ? [{ name: printer.name, endsAt: printer.endsAt }]
          : [],
      )
      .sort((a, b) => a.endsAt.getTime() - b.endsAt.getTime()),
    free: printers
      .filter((printer) => printer.state === 'idle' && !printer.needsCheck)
      .map((printer) => printer.name)
      .sort((a, b) => a.localeCompare(b)),
  };
}

/** A notification as the morning report sees it. */
export interface ReportNotification {
  kind: string;
  printerId: string | null;
  printerName: string;
  reason: string | null;
  detail: string | null;
  shelf: string | null;
  createdAt: Date;
}

/** The morning report (release spec 5.5): what finished, what failed and why, what waits. */
export interface MorningReport {
  kind: 'morning';
  finished: number;
  failed: Array<{ name: string; reason: string | null; detail: string | null }>;
  /** Plates that wait to be cleared now. */
  waitingToClear: number;
  /** When the first planned visit is; null when none is planned. */
  firstVisitAt: Date | null;
  /** What the chat's quiet hours put into the report instead of sending it, oldest first. */
  held: ReportNotification[];
}

/**
 * The morning report of a quiet stretch: the prints that finished and failed in it, the plates
 * waiting now, the first visit, and the notifications its shelves in "Into the report" held back.
 */
export function morningReport(input: {
  stretch: Interval;
  notifications: readonly ReportNotification[];
  printers: readonly ReportPrinter[];
  firstVisitAt: Date | null;
  modes: QuietModes;
  dangerRings: boolean;
}): MorningReport {
  const inStretch = input.notifications
    .filter((n) => n.createdAt >= input.stretch.from && n.createdAt < input.stretch.to)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return {
    kind: 'morning',
    finished: inStretch.filter((n) => n.kind === 'print_finished').length,
    failed: inStretch
      .filter((n) => n.kind === 'print_failed')
      .map((n) => ({ name: n.printerName, reason: n.reason, detail: n.detail })),
    waitingToClear: input.printers.filter((printer) => printer.state === 'awaiting_clear').length,
    firstVisitAt: input.firstVisitAt,
    held: inStretch.filter(
      (n) =>
        n.kind !== 'print_finished' &&
        n.kind !== 'print_failed' &&
        quietSound({ inStretch: true, modes: input.modes, dangerRings: input.dangerRings }, n) ===
          'report',
    ),
  };
}
