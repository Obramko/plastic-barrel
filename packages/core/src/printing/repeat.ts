import type { RunOutcome } from './run.ts';

/**
 * The part of a file that prints the plate again and again (`M808`, Klipper's `[sdcard_loop]`).
 * Positions are shares of the file, as Klipper counts `virtual_sdcard.progress`.
 */
export interface FileRepeat {
  /** How many passes the file asks for, two or more; null for no end. */
  passes: number | null;
  /** Where a pass begins: right after the line that opens the loop. */
  from: number;
  /** Where a pass ends: right after the line that closes the loop. */
  to: number;
  /** The slicer's filament of one pass, all slots together; null when the file does not say. */
  filamentMm: number | null;
  /** Loops inside a pass, such as repeated pushes of an ejector. */
  inner: Array<{ from: number; to: number }>;
}

/** Where a run stands in the loop of its file: each pass is a run of its own (repeated G-code design 5.2). */
export interface RunLoop {
  /** The id of the loop's first run, which its passes share. */
  id: string;
  /** Its place in the loop, from 1. */
  pass: number;
  /** The job's filament and print time when the pass began; 0 for the first. */
  markMm: number;
  markS: number;
  /** The scheduler started the file, so it decides whether another pass follows. */
  auto: boolean;
}

/** How many passes may still come after this one; null for a file without an end. */
export function passesLeft(repeat: FileRepeat, pass: number): number | null {
  return repeat.passes === null ? null : Math.max(0, repeat.passes - pass);
}

/**
 * Whether a finished print of the version leaves the bed empty: a person said that the plate's code
 * takes the parts off, and the version's file has the loop that code runs in.
 */
export function clearsPlate(
  plate: { clearsItself: boolean },
  version: { repeat?: FileRepeat | null },
): boolean {
  return plate.clearsItself && version.repeat != null;
}

/**
 * Whether the printer, standing at this share of the file, would end the repeats after the pass under
 * way. Before the loop begins the command does nothing, and in a loop inside the pass it would cut
 * that one short too.
 */
export function endsRepeats(repeat: FileRepeat, progress: number): boolean {
  return (
    progress < repeat.to &&
    passShare(repeat, progress) > BEGUN &&
    !repeat.inner.some(({ from, to }) => progress >= from - SHIFT && progress <= to + SHIFT)
  );
}

/**
 * The last share of the file at which the printer can still be told to end the repeats after the pass
 * under way: the end of the loop, or before the loops that end the pass, such as an ejector's pushes.
 */
export function lastToEnd(repeat: FileRepeat): number {
  let last = repeat.to;
  for (const { from, to } of repeat.inner.toSorted((a, b) => b.to - a.to)) {
    if (to + SHIFT >= last) last = Math.min(last, from - SHIFT);
  }
  return passShare(repeat, last) > BEGUN ? last : repeat.to;
}

/** The share of the pass under way that is done, from the share of the file. */
export function passShare(repeat: FileRepeat, progress: number): number {
  return Math.min(1, Math.max(0, (progress - repeat.from) / (repeat.to - repeat.from)));
}

/** A smaller fall of the position is noise, and the farm's marker line shifts a large file by less. */
const FALL = 0.001;
/** How far the marker line may shift the loops inside a pass, in a small file. */
const SHIFT = 0.01;
/** The share of a pass after which the printer is surely inside the loop. */
const BEGUN = 0.01;
/** How much less than the slicer's filament a finished pass may read. */
const SHORT = 0.05;

/** What a printer says about the run's own job while it prints or is paused. */
export interface PassReading {
  progress: number | null;
  filamentMm: number | null;
  printS: number | null;
}

/** Passes that ended, with the job's filament and print time at the end of the last one. */
export interface PassesEnded {
  ended: number;
  estimated: boolean;
  markMm: number;
  markS: number;
}

/** How a print ended, by its passes. */
export interface PrintFinish {
  missed: number;
  whole: boolean;
  /** Nobody saw the end and no filament reading tells how many passes there were. */
  uncounted: boolean;
}

/**
 * Sees the passes of a repeated file end (repeated G-code design 5.5). Klipper reports no pass and no
 * count: the position in the file goes back to the start of the loop, and nothing else in a print
 * moves it back. After a time without readings the filament tells how many ends were missed.
 */
export class PassWatch {
  readonly #repeat: FileRepeat;
  #markMm: number;
  #markS: number;
  #last: number | null = null;
  /** The last reading with filament in it; the mark before the first. */
  #before: { share: number; filamentMm: number; printS: number };
  #away = true;

  /** `from` is where the last finished pass ended, as the run keeps it. */
  constructor(repeat: FileRepeat, from: { markMm: number; markS: number }) {
    this.#repeat = repeat;
    this.#markMm = from.markMm;
    this.#markS = from.markS;
    this.#before = { share: 0, filamentMm: from.markMm, printS: from.markS };
  }

  /** The printer was out of reach, so ends may have been missed. */
  gap(): void {
    this.#away = true;
  }

  /** The passes that ended since the reading before; null for none. */
  seen({ progress, filamentMm, printS }: PassReading): PassesEnded | null {
    // Klipper's position is 0 only when it drops the print.
    if (progress === null || progress === 0) return null;
    const last = this.#last;
    const away = this.#away;
    const before = this.#before;
    // Less print time than before is another job: its history tells how this one ended.
    if (away && printS !== null && printS < before.printS) return null;
    this.#last = progress;
    this.#away = false;
    const back = last !== null && last - progress > FALL;
    const fell = back && !this.#sameInner(last, progress);
    const share = passShare(this.#repeat, progress);
    const used = away ? this.#passesOf(filamentMm, before.filamentMm) : null;
    if (filamentMm !== null) {
      this.#before = { share, filamentMm, printS: printS ?? before.printS };
    }
    // A pass does not use filament evenly, so its shares only choose between the counts that the
    // filament allows: on from the same place it is as many whole passes, back from it one more.
    const missed =
      used === null
        ? 0
        : Math.min(
            Math.floor(used + (fell ? 1 : 0) + SHORT),
            Math.max(
              Math.ceil(used - (fell ? 0 : 1) - SHORT),
              Math.round(used - share + before.share),
            ),
          );
    const ended = Math.max(fell ? 1 : 0, missed);
    if (ended === 0) return null;
    if (missed > 0) {
      const passS = ((printS ?? this.#markS) - this.#markS) / (ended + share);
      this.#markMm = (filamentMm ?? 0) - share * (this.#repeat.filamentMm ?? 0);
      this.#markS = (printS ?? this.#markS) - share * passS;
    } else {
      this.#markMm = filamentMm ?? this.#markMm;
      this.#markS = printS ?? this.#markS;
    }
    return { ended, estimated: away, markMm: this.#markMm, markS: this.#markS };
  }

  /**
   * What a print that ended had finished: the passes that ended unseen before the last one begun, and
   * whether that one is whole. `left` is how many could still come after the pass under way.
   */
  finish(outcome: RunOutcome, filamentMm: number | null, left: number | null): PrintFinish {
    const complete = outcome === 'complete';
    if (!this.#away) {
      const past = this.#last !== null && this.#last > this.#repeat.to + FALL;
      return { missed: 0, whole: complete || past, uncounted: false };
    }
    const used = this.#passesOf(filamentMm, this.#markMm);
    if (used === null) return { missed: 0, whole: complete, uncounted: true };
    const most = left ?? Number.POSITIVE_INFINITY;
    const ended = complete
      ? Math.max(1, Math.round(used)) - 1
      : Math.max(0, Math.floor(used + SHORT));
    return { missed: Math.min(ended, most), whole: complete || ended > most, uncounted: false };
  }

  /** The filament used since `fromMm`, in passes; null when nothing tells. */
  #passesOf(filamentMm: number | null, fromMm: number): number | null {
    const passMm = this.#repeat.filamentMm;
    if (filamentMm === null || passMm === null || passMm <= 0) return null;
    return (filamentMm - fromMm) / passMm;
  }

  #sameInner(before: number, after: number): boolean {
    return this.#repeat.inner.some(({ from, to }) => after >= from - SHIFT && before <= to + SHIFT);
  }
}
