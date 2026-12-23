import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { ChannelLink } from './links.ts';
import { type DoneWhat, type Language, text } from './messages.ts';
import type { MessageRef } from './record.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/**
 * What the buttons under "print finished" and a runout say in their callback data (spec M2c 7,
 * R15): `pb:<action>:<run id>`, `pb:sp:<printer id>` for "Spool replaced" (also "Yes" to "Spool
 * replaced?") and `pb:sk:<printer id>` for "No" to it (main design 4.5.16). Telegram allows 64
 * bytes of callback data; an action and an id take at most 45.
 *
 * - `c` Cleared, `r` Cleared, repeat, `x` Rejects… (opens the next buttons),
 * - `all` All rejected, `some` Some rejected.
 */
export type ClearAction = 'c' | 'r' | 'x' | 'all' | 'some';

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const CLEAR_DATA = new RegExp(`^pb:(c|r|x|all|some):(${ID})$`);
export const SPOOL_DATA = new RegExp(`^pb:sp:(${ID})$`);
export const SPOOL_KEPT_DATA = new RegExp(`^pb:sk:(${ID})$`);
/** "Switch off" under a left-on warning and "Back to auto" under a printer left in manual. */
export const SWITCH_OFF_DATA = new RegExp(`^pb:off:(${ID})$`);
export const AUTO_DATA = new RegExp(`^pb:auto:(${ID})$`);
/** "The bed is empty, print" under a start the camera held (empty bed check spec). */
export const BED_EMPTY_DATA = new RegExp(`^pb:be:(${ID})$`);
/** "Explain" under a stop the farm has no text for, which the AI is asked about; the id is the printer's. */
export const ASK_STOP_DATA = new RegExp(`^pb:ask:(${ID})$`);
/** "Explain" under a stop the farm knows; the id is the notification's. */
export const EXPLAIN_DATA = new RegExp(`^pb:ex:(${ID})$`);

/**
 * Counting rejects part by part (owner, 02.12): `pb:s:<run id>:<part index>:<count>` gives a part
 * its count, `pb:sw:<run id>:<part index>` asks for it as a typed number, and `pb:sb|sn:<run id>`
 * are Back and the part's label. `pb:sd|se:<run id>` are Done in the Google Chat dialog, `e` for a
 * run whose plate was cleared already and that waits for the numbers of its rejects.
 */
export const STEP_DATA = new RegExp(`^pb:s:(${ID}):(\\d{1,2}):(\\d{1,3})$`);
export const TYPE_DATA = new RegExp(`^pb:sw:(${ID}):(\\d{1,2})$`);
export const STEPPER_DATA = new RegExp(`^pb:s([dbne]):(${ID})$`);
/** "Rejects…" under "say how many parts were rejected": `pb:n:<run id>`, the run that waits. */
export const DETAILS_DATA = new RegExp(`^pb:n:(${ID})$`);

export const stepButtonData = (runId: string, part: number, count: number): string =>
  `pb:s:${runId}:${part}:${count}`;
export const typeButtonData = (runId: string, part: number): string => `pb:sw:${runId}:${part}`;
export const stepperButtonData = (action: 'd' | 'b' | 'n' | 'e', runId: string): string =>
  `pb:s${action}:${runId}`;
export const detailsButtonData = (runId: string): string => `pb:n:${runId}`;

/**
 * "Repair, all rejected" (clear-to-repair spec 6.4): `pb:rp:<run id>` opens the reasons in place of
 * the count, `pb:rt:<run id>:<index>` ticks or unticks the reason at that place in
 * `REPAIR_REASONS`, `pb:rd:<run id>` is Done and `pb:rb:<run id>` is Back to the count.
 */
export const REPAIR_OPEN_DATA = new RegExp(`^pb:rp:(${ID})$`);
export const REPAIR_DATA = new RegExp(`^pb:r([tdb]):(${ID})(?::(\\d))?$`);
export const repairButtonData = (action: 'p' | 't' | 'd' | 'b', runId: string, index?: number) =>
  `pb:r${action}:${runId}${index === undefined ? '' : `:${index}`}`;

/** Why a printer goes to repair, in the order the app lists them; a toggle names a reason by its place. */
export const REPAIR_REASONS = [
  'clogged_nozzle',
  'adhesion',
  'extruder',
  'mechanical',
  'heating',
  'sensor_or_probe',
  'other',
] as const;
export type RepairReason = (typeof REPAIR_REASONS)[number];

/**
 * The rows that stand in place of the count once "Repair, all rejected" is pressed: the reasons two
 * per row with "Other" alone, a tick on the ones `ticked` holds (by place), then Done and Back.
 */
export function repairRows(
  language: Language,
  runId: string,
  ticked: ReadonlySet<number>,
): ButtonRow[] {
  const texts = text(language);
  const buttons = REPAIR_REASONS.map((reason, index) => ({
    text: `${ticked.has(index) ? '✓ ' : ''}${texts.repairReason[reason]}`,
    data: repairButtonData('t', runId, index),
  }));
  const other = buttons.pop() as Button;
  const rows: ButtonRow[] = [];
  for (let start = 0; start < buttons.length; start += 2)
    rows.push(buttons.slice(start, start + 2));
  return [
    ...rows,
    [other],
    [
      { text: texts.repairDoneButton, data: repairButtonData('d', runId), icon: 'done' },
      { text: texts.repairBackButton, data: repairButtonData('b', runId), icon: 'back' },
    ],
  ];
}

export const clearButtonData = (action: ClearAction, runId: string): string =>
  `pb:${action}:${runId}`;
export const spoolButtonData = (printerId: string): string => `pb:sp:${printerId}`;
export const spoolKeptButtonData = (printerId: string): string => `pb:sk:${printerId}`;
export const switchOffButtonData = (printerId: string): string => `pb:off:${printerId}`;
export const autoButtonData = (printerId: string): string => `pb:auto:${printerId}`;
export const bedEmptyButtonData = (printerId: string): string => `pb:be:${printerId}`;
export const askStopButtonData = (printerId: string): string => `pb:ask:${printerId}`;
export const explainButtonData = (notificationId: string): string => `pb:ex:${notificationId}`;

/**
 * A button under a message: what it says and the data a press sends back. Each channel draws it in
 * its own way (an inline keyboard in Telegram, a card button in Google Chat).
 */
export interface Button {
  text: string;
  data: string;
  /**
   * What the button does, for the icon a channel draws in front of its text: Telegram an emoji,
   * Google Chat a Material icon (clear-to-repair spec 6.4). Only the clearing buttons have one.
   */
  icon?: ButtonIcon;
}

/** The clearing buttons' icons. */
export type ButtonIcon =
  | 'cleared'
  | 'repeat'
  | 'rejects'
  | 'all_rejected'
  | 'some_rejected'
  | 'repair'
  | 'done'
  | 'back';
export type ButtonRow = Button[];

/** What a person did with a button, for the note it leaves: who and what. */
export interface Done {
  what: DoneWhat;
  who: string;
  /** How many parts were rejected, for `rejects`. */
  count?: number;
}

/**
 * The buttons of one plate or spool under a sent message. `id` is the run a clear or the numbers
 * of its rejects (`details`) name, or the printer a spool change or "Spool replaced?"
 * (`spool_question`) names, the notification for `explain`, or the printer for `ask_stop`.
 */
export interface Control {
  kind:
    | 'clear'
    | 'details'
    | 'spool'
    | 'spool_question'
    | 'same_filament'
    | 'switch_off'
    | 'auto'
    | 'bed_empty'
    | 'explain'
    | 'ask_stop';
  id: string;
  /** The notification the buttons belong to; its line carries the note once someone pressed. */
  eventId: string;
  printerName: string;
  /** Whether the chat offers the repeat. */
  repeat: boolean;
  /** The rows that stand in place of the buttons while the rejects stepper is open; null otherwise. */
  open: ButtonRow[] | null;
}

/**
 * The rows of buttons for a control; `named` puts the printer's name on every button, for a grouped
 * message, so a press in the wrong row cannot pass for one in the right one.
 */
export function controlRows(language: Language, control: Control, named: boolean): ButtonRow[] {
  const texts = text(language);
  const label = (name: string) => (named ? texts.printerButton(control.printerName, name) : name);
  if (control.kind === 'spool') {
    return [[{ text: label(texts.spoolReplacedButton), data: spoolButtonData(control.id) }]];
  }
  if (control.kind === 'switch_off') {
    return [[{ text: label(texts.switchOffButton), data: switchOffButtonData(control.id) }]];
  }
  if (control.kind === 'details' && control.open === null) {
    return [
      [{ text: label(texts.rejectsButton), data: detailsButtonData(control.id), icon: 'rejects' }],
    ];
  }
  if (control.kind === 'auto') {
    return [[{ text: label(texts.backToAutoButton), data: autoButtonData(control.id) }]];
  }
  if (control.kind === 'bed_empty') {
    return [[{ text: label(texts.bedEmptyButton), data: bedEmptyButtonData(control.id) }]];
  }
  if (control.kind === 'ask_stop') {
    return [[{ text: label(texts.explainButton), data: askStopButtonData(control.id) }]];
  }
  if (control.kind === 'explain') {
    return [[{ text: label(texts.explainButton), data: explainButtonData(control.id) }]];
  }
  // Without tracking only "Yes" fits a chat: changing the list or choosing a spool is the app's.
  if (control.kind === 'same_filament') {
    return [[{ text: label(texts.yesButton), data: spoolKeptButtonData(control.id) }]];
  }
  if (control.kind === 'spool_question') {
    return [
      [
        { text: label(texts.yesButton), data: spoolButtonData(control.id) },
        { text: label(texts.noButton), data: spoolKeptButtonData(control.id) },
      ],
    ];
  }
  if (control.open !== null) return control.open;
  return [
    [
      { text: label(texts.clearedButton), data: clearButtonData('c', control.id), icon: 'cleared' },
      ...(control.repeat
        ? [
            {
              text: label(texts.clearedRepeatButton),
              data: clearButtonData('r', control.id),
              icon: 'repeat' as const,
            },
          ]
        : []),
      { text: label(texts.rejectsButton), data: clearButtonData('x', control.id), icon: 'rejects' },
    ],
  ];
}

/** The most parts the Google Chat dialog counts, a drop-down each. */
export const MAX_STEPPER_PARTS = 20;

/** A part with at most this many on the plate gets a button for each count; more, the fewest alone. */
export const MAX_COUNT_BUTTONS = 10;
/** Number buttons in one row. */
const COUNTS_PER_ROW = 6;

/** One part of a run the stepper counts: its rejects may go from what the printer skipped up to what the run made. */
export interface StepperPart {
  id: string;
  name: string;
  min: number;
  max: number;
  count: number;
}

/** What the stepper needs of a run (`GET /api/print-runs/{id}`). */
export interface StepperRun {
  versionId: string | null;
  source: string;
  yields: Record<string, number>;
  allocation: Array<{ partId: string; partName: string; count: number }>;
  excludedParts: Record<string, number>;
  /** The rejects the run has; a run whose plate was cleared opens with them. */
  rejects?: Record<string, number>;
}

/**
 * What the stepper is counting: the rejects of a plate still to be cleared (`clear`), or of a run
 * whose plate was cleared with "Some rejected" and that waits for the numbers (`details`).
 */
export type StepperMode = 'clear' | 'details';

/**
 * The parts a run made, as the server checks rejects against them (`reject_above_yield`): its
 * allocation lines summed, or its yields for a print started from the printer; none for a run with
 * no plate version. Each starts at what the printer skipped, which cannot be taken back.
 */
export function stepperParts(
  run: StepperRun,
  partNames: ReadonlyMap<string, string>,
  anonymous: string,
): StepperPart[] {
  if (run.versionId === null) return [];
  const made = new Map<string, number>();
  // The parts list names every part; the run's own lines win, as in the web dialog.
  const names = new Map(partNames);
  for (const line of run.allocation) names.set(line.partId, line.partName);
  if (run.source === 'printer') {
    for (const [partId, count] of Object.entries(run.yields)) made.set(partId, count);
  } else {
    for (const line of run.allocation) {
      made.set(line.partId, (made.get(line.partId) ?? 0) + line.count);
    }
  }
  // By name, so the rows come in the same order whichever way the run lists its parts.
  return [...made]
    .filter(([, max]) => max > 0)
    .map(([id, max]) => {
      const min = Math.min(run.excludedParts[id] ?? 0, max);
      const count = Math.min(max, Math.max(min, run.rejects?.[id] ?? 0));
      return { id, name: names.get(id) ?? anonymous, min, max, count };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The rows that stand in place of a plate's buttons while its rejects are counted (owner, 02.12):
 * All rejected and Some rejected, then the part at `index` with a button for each count it may
 * have, from what the printer skipped up to what the plate made (the fewest alone for more than
 * ten), the pencil that asks for a typed number, and Back. A run that waits for details was cleared
 * already, so it gets no All rejected and Some rejected; one with no parts gets those two and Back.
 */
export function stepperRows(
  language: Language,
  runId: string,
  parts: readonly StepperPart[],
  mode: StepperMode = 'clear',
  index = 0,
): ButtonRow[] {
  const texts = text(language);
  const part = parts[index];
  const counts =
    part === undefined
      ? []
      : part.max <= MAX_COUNT_BUTTONS
        ? Array.from({ length: part.max - part.min + 1 }, (_, i) => part.min + i)
        : [part.min];
  const numbers: ButtonRow[] = [];
  for (let start = 0; start < counts.length; start += COUNTS_PER_ROW) {
    numbers.push(
      counts
        .slice(start, start + COUNTS_PER_ROW)
        .map((count) => ({ text: String(count), data: stepButtonData(runId, index, count) })),
    );
  }
  const back: Button = {
    text: texts.backButton,
    data: stepperButtonData('b', runId),
    icon: 'back',
  };
  return [
    ...(mode === 'details'
      ? []
      : ([
          [
            {
              text: texts.allRejectedButton,
              data: clearButtonData('all', runId),
              icon: 'all_rejected',
            },
            {
              text: texts.someRejectedButton,
              data: clearButtonData('some', runId),
              icon: 'some_rejected',
            },
          ],
          [{ text: texts.repairButton, data: repairButtonData('p', runId), icon: 'repair' }],
        ] satisfies ButtonRow[])),
    ...(part === undefined
      ? [[back]]
      : [
          [
            {
              text: texts.stepperPart(
                parts.length > 1 ? `${part.name} (${index + 1}/${parts.length})` : part.name,
              ),
              data: stepperButtonData('n', runId),
            },
          ],
          ...numbers,
          [{ text: '✏️', data: typeButtonData(runId, index) }, back],
        ]),
  ];
}

/** What the bot asks of the message it sent, to change its buttons and the note under a press. */
export interface ControlHost {
  /** Shows `rows` in place of a plate's buttons, or the plate's own again for null; false when the message is not remembered. */
  show(
    address: string,
    messageId: MessageRef,
    id: string,
    rows: ButtonRow[] | null,
  ): Promise<boolean>;
  /** Takes the buttons off every copy of the notification and notes who did what; false when the message is not remembered. */
  finish(address: string, messageId: MessageRef, id: string, done: Done): Promise<boolean>;
  /** The run "say how many parts were rejected" in the message asks about; null when not known. */
  detailsRunAt?(address: string, messageId: MessageRef): string | null;
}

/** What the schedulers would start next on a printer, as far as `farmStartsNext` reads it. */
export interface NextStart {
  printerId: string;
  start: { awaitsConfirmation: readonly string[] } | null;
  nothing: { why: string } | null;
}

/**
 * The printers whose next print the farm starts itself (clear-to-repair spec 10): auto starts are
 * on, the printer is in auto, and its queues give it a plate now without a person's confirmation,
 * once their conditions allow or once the rest of its visit is cleared, or the schedulers have not
 * decided for it yet. It is when the app
 * shows the farm's mark on the printer's name, and when the bots leave "Cleared, repeat" out.
 */
export function farmStartsNext(
  scheduler: 'on' | 'off',
  printers: ReadonlyArray<{ id: string; mode: string }>,
  decisions: readonly NextStart[],
): Set<string> {
  if (scheduler !== 'on') return new Set();
  const next = new Map(decisions.map((decision) => [decision.printerId, decision]));
  return new Set(
    printers
      .filter((printer) => {
        if (printer.mode !== 'auto') return false;
        const decision = next.get(printer.id);
        if (decision === undefined) return true;
        if (decision.start !== null) return decision.start.awaitsConfirmation.length === 0;
        const why = decision.nothing?.why;
        return why === 'conditions' || why === 'together';
      })
      .map((printer) => printer.id),
  );
}

/** The printers whose next print the farm starts itself, read from the server now. */
export function farmStartsNextOf(client: Client): () => Promise<ReadonlySet<string>> {
  return async () => {
    const mode = await client.GET('/api/scheduler/mode');
    if (mode.data === undefined) throw new Error('Could not load the scheduler mode');
    if (mode.data.mode !== 'on') return new Set();
    const [printers, next] = await Promise.all([
      client.GET('/api/printers'),
      client.GET('/api/scheduler/next'),
    ]);
    if (printers.data === undefined || next.data === undefined) {
      throw new Error('Could not load what the farm starts next');
    }
    return farmStartsNext(mode.data.mode, printers.data, next.data.decisions);
  };
}

/** The run waiting on each printer's plate, by printer id: the token "Cleared" names. */
export function waitingRunsOf(client: Client): () => Promise<ReadonlyMap<string, string>> {
  return async () => {
    const { data } = await client.GET('/api/print-runs', { params: { query: { waiting: true } } });
    if (data === undefined) throw new Error('Could not load the runs waiting for a clear');
    return new Map(
      data.flatMap((run) => (run.printerId === null ? [] : [[run.printerId, run.id] as const])),
    );
  };
}

/**
 * The oldest run of a printer that waits for the numbers of its rejects: the one "say how many
 * parts were rejected" asks about. Null when none waits.
 */
export function detailsRunOf(client: Client): (printerId: string) => Promise<string | null> {
  return async (printerId) => {
    const { data } = await client.GET('/api/print-runs', {
      params: { query: { printerId, limit: 50 } },
    });
    if (data === undefined) throw new Error('Could not load the printer’s runs');
    // Newest first, so the last one that waits is the oldest.
    return data.filter((run) => run.details === 'needs_details').at(-1)?.id ?? null;
  };
}

/** How long the stepper's counts are kept in memory after the last press (M2c R15). */
export const STEPPER_MS = 3_600_000;

/** The outcome the core records for each clear action. */
export const OUTCOMES = {
  c: 'good',
  r: 'repeat',
  all: 'all_rejected',
  some: 'some_rejected',
} as const;

/** What the note under a message says each clear action did. */
export const WHAT: Record<keyof typeof OUTCOMES, DoneWhat> = {
  c: 'cleared',
  r: 'repeat',
  all: 'all_rejected',
  some: 'some_rejected',
};

/** How the core answered a press: the status and the code of its error, 0 when it did not answer. */
export interface Answer {
  ok: boolean;
  status: number;
  code: string | undefined;
}

export type Texts = ReturnType<typeof text>;

/** What the bot says when the core refused a clear. */
export function clearRefusal(
  texts: Texts,
  action: ClearAction | 'done',
  answer: Answer,
  sender: ChannelLink,
): string {
  if (answer.status === 403) {
    const mayClear = sender.permissions.includes('printers.operate');
    if (action === 'r' && mayClear) return texts.cannotStart;
    return (action === 'all' || action === 'done' || action === 'x') && mayClear
      ? texts.cannotReject
      : texts.cannotOperate;
  }
  if (answer.code === 'link_not_found') return texts.notLinked;
  // The plate was cleared meanwhile, or the run is gone: either way nothing is left to do.
  if (['stale_clear', 'not_found', 'printer_not_found'].includes(answer.code ?? '')) {
    return texts.alreadyCleared;
  }
  if (answer.code === 'plate_in_use') return texts.plateInUse;
  return texts.apiDown;
}

/** What the bot says when the core refused "Spool replaced". */
/** Why a "Switch off" or "Back to auto" did not go, for the person who pressed (spec 11.2). */
export function controlRefusal(texts: Texts, answer: Answer): string {
  if (answer.status === 403) return texts.mayNotDoThat;
  if (answer.code === 'link_not_found') return texts.notLinked;
  if (answer.code === 'printer_not_found') return texts.printerGone;
  if (answer.code === 'printing' || answer.code === 'paused') return texts.stillPrinting;
  return texts.apiDown;
}

export function spoolRefusal(texts: Texts, answer: Answer): string {
  if (answer.status === 403) return texts.cannotOperate;
  if (answer.code === 'link_not_found') return texts.notLinked;
  if (answer.code === 'printer_not_found') return texts.printerGone;
  if (answer.code === 'no_filament_known') return texts.noFilamentKnown;
  if (answer.code === 'no_unused_spool') return texts.noUnusedSpool;
  if (answer.code === 'spoolman_unreachable') return texts.spoolmanDown;
  return texts.apiDown;
}
