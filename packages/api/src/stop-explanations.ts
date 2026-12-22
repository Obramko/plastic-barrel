import {
  type FarmNotification,
  type FarmRuntime,
  type Language,
  type RecognisedStop,
  recogniseStop,
  type StopCause,
  sharedCause,
  stopText,
} from '@plastic-barrel/core';
import type {
  KioskShows,
  LabelledRun,
  NotificationRepository,
  PrinterLogRepository,
  PrintRunRepository,
} from '@plastic-barrel/db';
import { showsPrinter } from './kiosk-shows.ts';

/** How far apart two printers may stop and still count as stopped together. */
const TOGETHER_MS = 10_000;
/** How far from a print's end a stop of its printer still explains the end. */
const RUN_STOP_MS = 60_000;
/** How long after a stop a message may still tell of it: a failed print is told once Klipper runs again. */
const TOLD_LATE_MS = 24 * 3600 * 1000;
/** The notifications whose `detail` is Klipper's; in others it is what a person wrote. */
const TELL_OF_STOPS: ReadonlySet<string> = new Set([
  'needs_check',
  'print_failed',
  'print_cancelled',
]);

/**
 * The farm's own words for a print that failed, which say that it ended and not why. The printer's
 * log may know more; any other reason is the printer's or a person's and speaks for itself.
 */
const FARM_WORDS: ReadonlySet<string | null> = new Set([
  null,
  'the printer reported an error',
  'the printer stopped printing',
  'Klipper shut down during the print',
  'Klipper disconnected during the print',
  'it did not start',
]);

export interface StopExplanation {
  cause: StopCause;
  /** Klipper's own message, its first line. */
  message: string;
  what: string;
  together: { sentence: string; printers: Array<{ id: string; name: string }> } | null;
  checks: string[];
}

/** Who reads an explanation: in which language, and what of the farm they see (null: all of it). */
export interface StopReader {
  language: Language;
  shows: KioskShows | null;
}

interface FoundStop {
  stop: RecognisedStop;
  printerId: string | null;
  at: Date;
}

type Told = Pick<FarmNotification, 'detail'> & { kind: string };

const toldStop = ({ kind, detail }: Told): RecognisedStop | null =>
  TELL_OF_STOPS.has(kind) ? recogniseStop(detail ?? null) : null;

/** Whether a notification carries a stop the farm can explain; null when it does not. */
export function notifiedCause(notification: Told): StopCause | null {
  return toldStop(notification)?.cause ?? null;
}

export interface StopExplanationDeps {
  farm: Pick<FarmRuntime, 'view' | 'views'>;
  printerLog: Pick<PrinterLogRepository, 'get' | 'stops'>;
  notifications: Pick<NotificationRepository, 'get'>;
  runs: Pick<PrintRunRepository, 'get'>;
}

/** Explains, on request, why a printer stopped (explain printer stops spec, part 1). */
export class StopExplanations {
  readonly #deps: StopExplanationDeps;

  constructor(deps: StopExplanationDeps) {
    this.#deps = deps;
  }

  /** The stop a log entry of the printer records; null for an unknown one or no such entry. */
  async ofLogEntry(
    printerId: string,
    entryId: string,
    reader: StopReader,
  ): Promise<StopExplanation | null> {
    const entry = await this.#deps.printerLog.get(printerId, entryId);
    if (entry?.condition !== 'klipper_shutdown' && entry?.condition !== 'klipper_error')
      return null;
    const stop = recogniseStop(entry.message);
    return stop === null ? null : this.#explain({ stop, printerId, at: entry.raisedAt }, reader);
  }

  /** Why a print failed; null when the farm does not know or there is no such run. */
  async ofRun(runId: string, reader: StopReader): Promise<StopExplanation | null> {
    const run = await this.#deps.runs.get(runId);
    if (run === null) return null;
    const found = (await this.#ofRuns([run])).get(run.id);
    return found === undefined ? null : this.#explain(found, reader);
  }

  /** The stop a notification told of; null when it told of none the farm knows, or is gone. */
  async ofNotification(
    id: string,
    reader: StopReader,
  ): Promise<(StopExplanation & { printerName: string }) | null> {
    const notification = await this.#deps.notifications.get(id);
    const stop = notification === null ? null : toldStop(notification);
    if (notification === null || stop === null) return null;
    const { printerId, printerName, createdAt } = notification;
    const at = await this.#stoppedAt(stop, printerId, createdAt);
    return { ...(await this.#explain({ stop, printerId, at }, reader)), printerName };
  }

  /** When the printer last logged the stop a message of `told` is about; `told` when it did not. */
  async #stoppedAt(stop: RecognisedStop, printerId: string | null, told: Date): Promise<Date> {
    if (printerId === null) return told;
    const logged = await this.#deps.printerLog.stops(
      new Date(told.getTime() - TOLD_LATE_MS),
      new Date(told.getTime() + TOGETHER_MS),
      [printerId],
    );
    const same = logged.filter((entry) => recogniseStop(entry.message)?.line === stop.line);
    return same.at(-1)?.raisedAt ?? told;
  }

  /** The causes of the failed runs among `runs` that the farm can explain, by run id. */
  async causesOf(runs: readonly EndedRun[]): Promise<Map<string, StopCause>> {
    const found = await this.#ofRuns(runs);
    return new Map([...found].map(([id, { stop }]) => [id, stop.cause]));
  }

  async #ofRuns(runs: readonly EndedRun[]): Promise<Map<string, FoundStop>> {
    const found = new Map<string, FoundStop>();
    const asked: Array<{ id: string; printerId: string; at: Date }> = [];
    for (const run of runs) {
      const at = run.reachedAt.ended;
      if (run.outcome !== 'error' || at === undefined) continue;
      const stop = recogniseStop(run.reason);
      if (stop !== null) found.set(run.id, { stop, printerId: run.printerId, at });
      else if (run.printerId !== null && FARM_WORDS.has(run.reason)) {
        asked.push({ id: run.id, printerId: run.printerId, at });
      }
    }
    if (asked.length === 0) return found;
    const ends = asked.map((run) => run.at.getTime());
    const logged = await this.#deps.printerLog.stops(
      new Date(Math.min(...ends) - RUN_STOP_MS),
      new Date(Math.max(...ends) + RUN_STOP_MS),
      [...new Set(asked.map((run) => run.printerId))],
    );
    for (const { id, printerId, at } of asked) {
      const away = (entry: { raisedAt: Date }) => Math.abs(entry.raisedAt.getTime() - at.getTime());
      const nearest = logged
        .filter((entry) => entry.printerId === printerId && away(entry) <= RUN_STOP_MS)
        .sort((a, b) => away(a) - away(b))[0];
      const stop = recogniseStop(nearest?.message ?? null);
      if (nearest === undefined || stop === null) continue;
      found.set(id, { stop, printerId, at: nearest.raisedAt });
    }
    return found;
  }

  async #explain(found: FoundStop, reader: StopReader): Promise<StopExplanation> {
    const { stop } = found;
    const printers = await this.#stoppedWith(found, reader.shows);
    const text = stopText(
      stop,
      printers.map((printer) => printer.name),
      reader.language,
    );
    return {
      cause: stop.cause,
      message: stop.line,
      what: text.what,
      together: text.together === null ? null : { sentence: text.together, printers },
      checks: text.checks,
    };
  }

  /**
   * The other printers of the location that stopped at the same moment for a reason shared power
   * explains, of those the reader sees. An archived printer has no view, so it never counts.
   */
  async #stoppedWith(
    { stop, printerId, at }: FoundStop,
    shows: KioskShows | null,
  ): Promise<Array<{ id: string; name: string }>> {
    const here = printerId === null ? null : this.#deps.farm.view(printerId);
    if (here === null || !sharedCause(stop.cause)) return [];
    const logged = await this.#deps.printerLog.stops(
      new Date(at.getTime() - TOGETHER_MS),
      new Date(at.getTime() + TOGETHER_MS),
    );
    const stopped = new Set(
      logged
        .filter((entry) => {
          const other = recogniseStop(entry.message);
          return other !== null && sharedCause(other.cause);
        })
        .map((entry) => entry.printerId),
    );
    return this.#deps.farm
      .views()
      .filter(
        (view) =>
          view.id !== here.id &&
          stopped.has(view.id) &&
          view.location.id === here.location.id &&
          showsPrinter(shows, view),
      )
      .map(({ id, name }) => ({ id, name }));
  }
}

type EndedRun = Pick<LabelledRun, 'id' | 'printerId' | 'outcome' | 'reason' | 'reachedAt'>;
