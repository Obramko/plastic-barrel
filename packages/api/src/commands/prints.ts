import {
  clockAt,
  controlRefusal,
  type Draft,
  type Named,
  type PrintRefusal,
} from '@plastic-barrel/core';
import type { BookPrinter, BookRun } from './book.ts';
import { answers, type Picked, pick, yesOrNo } from './choose.ts';
import {
  type ActionHandler,
  type Button,
  type CommandContext,
  lacks,
  type Resolution,
  type RunResult,
} from './model.ts';
import { alsoWork } from './work.ts';

type PrintAction = 'pause' | 'resume' | 'cancel';
type PrintDraft = Extract<Draft, { printers: Named[] }>;

interface PrintsInput {
  printers: Picked[];
  /** What else the one name means: the work with that name, as an answer. */
  work?: { words: string; id: string; label: string } | null;
  /** The print a started cancel paused, and by when the farm must have seen that pause. */
  paused?: { print: string; by: string };
}

interface PrintsOutcome {
  action: PrintAction;
  /** Whether this pause is the first half of a cancel. */
  toCancel: boolean;
  at: string;
  printers: {
    id: string;
    name: string;
    print: string;
    state: 'done' | 'waiting' | 'failed';
    text: string;
    /** By when the farm must have seen the pause this made; a later one is another pause. */
    by: string;
  }[];
}

/** How long the farm may take to see a pause the printer took. */
const SEEN_MS = 30_000;

/** How long a started cancel leaves a print paused before the bot asks about it once more. */
const REMIND_MS = 30 * 60_000;

/** Run states before the first layer: a print start holds the printer. */
const STARTING = new Set(['waiting_for_power', 'uploading', 'preheating', 'starting']);

const ROUTES: Record<PrintAction, string> = {
  pause: 'pause',
  resume: 'resume',
  cancel: 'cancel-print',
};

/** The codes of the control routes that say something else in a chat, or that a rule here gives. */
const WHY: Partial<Record<string, PrintRefusal>> = {
  paused: 'already_paused',
  printing: 'not_paused',
};

const runOn = (printer: BookPrinter, runs: BookRun[]) =>
  runs.find((run) => run.printerId === printer.id) ?? null;

/** Tells one print from the next on the same printer; the passes of a repeated plate are one print. */
function printKey(printer: BookPrinter, run: BookRun | null): string {
  return `${printer.id}/${run?.loop?.id ?? run?.id ?? ''}/${printer.snapshot.job.filename ?? ''}`;
}

/** Whether two keys name one print; a print begun at the printer gets its run a moment later. */
function samePrint(a: string | undefined, b: string): boolean {
  if (a === undefined) return false;
  const [printerA, runA, ...fileA] = a.split('/');
  const [printerB, runB, ...fileB] = b.split('/');
  if (printerA !== printerB) return false;
  return runA !== '' && runB !== '' ? runA === runB : fileA.join('/') === fileB.join('/');
}

/** Whether a printer stands in the pause seen by `by`; one that was just made may not show yet. */
function samePause({ snapshot, pausedSince }: BookPrinter, by: string, now: Date): boolean {
  if (snapshot.job.state !== 'paused') return now.toISOString() <= by;
  return pausedSince == null || pausedSince <= by;
}

/** Whether two cards are about the same prints in the same state. */
function holds(before: string, now: string): boolean {
  const [a, b] = [before, now].map((same) => JSON.parse(same) as string[]);
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  return a.every((key, at) => key === b[at] || samePrint(key, b[at] ?? ''));
}

/** What a printer prints: the plate's name, else the file's, and the pass of a repeated plate. */
function printed(printer: BookPrinter, run: BookRun | null, ctx: CommandContext): string {
  const name = run?.plate?.name ?? fileName(printer, run);
  return printer.passes == null ? name : `${name}, ${passOf(printer.passes, ctx)}`;
}

const passOf = ({ number, planned }: NonNullable<BookPrinter['passes']>, ctx: CommandContext) =>
  ctx.texts.prints.pass(number, planned);

function fileName(printer: BookPrinter, run: BookRun | null): string {
  const path = run?.path ?? printer.snapshot.job.filename ?? '';
  return (path.split('/').at(-1) ?? path).replace(/\.(gcode|3mf|gco|g)$/i, '');
}

function refusal(
  action: PrintAction,
  printer: BookPrinter,
  run: BookRun | null,
  ctx: CommandContext,
): PrintRefusal | null {
  const code = controlRefusal(
    { ...printer, startInProgress: run !== null && STARTING.has(run.state) },
    action,
  );
  if (code !== null) return WHY[code] ?? (code as PrintRefusal);
  const anyPause = ctx.person.permissions.has('prints.pause');
  return action === 'resume' && !anyPause && run?.pauseChange == null ? 'not_at_change' : null;
}

const sentence = (printer: BookPrinter, run: BookRun | null, ctx: CommandContext) =>
  ctx.texts.prints.prints(
    printed(printer, run, ctx),
    printer.endsAt === null ? null : clockAt(new Date(printer.endsAt), ctx.timeZone),
  );

async function start(
  action: PrintAction,
  named: readonly Named[],
  ctx: CommandContext,
): Promise<Picked[]> {
  const [printers, runs] = await Promise.all([ctx.book.printers(), ctx.book.openRuns()]);
  const can = (printer: BookPrinter) =>
    refusal(action, printer, runOn(printer, runs), ctx) === null;
  return named.map((one) => pick(one, printers, ({ name }) => name, can));
}

/** Asks which printer the first unclear name means; null when all are found. */
async function which(input: PrintsInput, ctx: CommandContext): Promise<Resolution | null> {
  const at = input.printers.findIndex((one) => !('id' in one));
  const unclear = input.printers[at];
  if (unclear === undefined || 'id' in unclear) return null;
  const { whichPrinter, noPrinter, somethingElse } = ctx.texts;
  const text = unclear.known ? whichPrinter(unclear.words) : noPrinter(unclear.words);
  const names = new Map((await ctx.book.printers()).map(({ id, name }) => [id, name]));
  const choices = unclear.options.flatMap((id): Button[] => {
    const label = names.get(id);
    if (label === undefined) return [];
    return [{ label, do: { do: 'set', patch: { printers: input.printers.with(at, { id }) } } }];
  });
  return {
    kind: 'ask',
    text,
    rows: answers(ctx, choices, { what: 'name', label: somethingElse, text }),
  };
}

async function typed(
  action: PrintAction,
  input: PrintsInput,
  answer: number | Named,
  ctx: CommandContext,
): Promise<PrintsInput | null> {
  const at = input.printers.findIndex((one) => !('id' in one));
  if (at < 0 || typeof answer === 'number') return null;
  const [found] = await start(action, [answer], ctx);
  return found === undefined ? null : { ...input, printers: input.printers.with(at, found) };
}

/** The printers named, each once, with what runs on them. */
async function named(
  input: PrintsInput,
  ctx: CommandContext,
): Promise<{ printer: BookPrinter; run: BookRun | null }[]> {
  const [printers, runs] = await Promise.all([ctx.book.printers(), ctx.book.openRuns()]);
  const ids = new Set(input.printers.flatMap((one) => ('id' in one ? [one.id] : [])));
  return printers
    .filter(({ id }) => ids.has(id))
    .map((printer) => ({ printer, run: runOn(printer, runs) }));
}

/** Sends the command to each printer, one after another. */
async function send(
  action: PrintAction,
  targets: { printer: { id: string; name: string }; print: string }[],
  toCancel: boolean,
  ctx: CommandContext,
): Promise<PrintsOutcome> {
  const { prints } = ctx.texts;
  const done = { pause: prints.paused, resume: prints.resumed, cancel: prints.cancelled }[action];
  const printers: PrintsOutcome['printers'] = [];
  const by = new Date(ctx.now.getTime() + SEEN_MS).toISOString();
  for (const { printer, print } of targets) {
    const { id, name } = printer;
    const url = `/api/printers/${id}/${ROUTES[action]}`;
    const { status, body } = await ctx.act({ method: 'POST', url });
    const say = (state: 'done' | 'waiting' | 'failed', text: string) =>
      printers.push({ id, name, print, state, text, by });
    if (status === 204) say('done', done(name));
    else if (status === 202) say('waiting', prints.waits(name));
    else say('failed', whyNot(name, body, ctx));
  }
  return { action, toCancel, at: ctx.now.toISOString(), printers };
}

/** The app's reason for a refused command, in the words of a chat. */
function whyNot(name: string, body: unknown, ctx: CommandContext): string {
  const { code = '', error = '' } = (body ?? {}) as { code?: string; error?: string };
  return ctx.texts.prints.refusedAs(name, WHY[code] ?? code, error);
}

function resultOf(outcome: PrintsOutcome, ctx: CommandContext): RunResult {
  const { printers, action, toCancel } = outcome;
  const states = new Set(printers.map(({ state }) => state));
  const text = printers.map((one) => one.text).join('\n');
  if (states.has('waiting')) return { state: 'waiting', text, outcome };
  if (!states.has('done')) return { state: 'failed', text, outcome };
  const [first] = printers;
  if (toCancel && first !== undefined) {
    const { print, by } = first;
    return { state: 'again', text, outcome, patch: { paused: { print, by } } };
  }
  const undo = action === 'pause' ? { undo: ctx.texts.prints.resume } : {};
  return { state: 'done', text, outcome, ...undo };
}

async function settle(stored: unknown, ctx: CommandContext): Promise<RunResult | null> {
  const outcome = stored as PrintsOutcome;
  const { prints } = ctx.texts;
  const [all, runs] = await Promise.all([ctx.book.printers(), ctx.book.openRuns()]);
  const pausing = outcome.action === 'pause';
  const printers = await Promise.all(
    outcome.printers.map(async (one) => {
      if (one.state !== 'waiting') return one;
      const printer = all.find(({ id }) => id === one.id);
      if (printer === undefined)
        return { ...one, state: 'failed' as const, text: prints.unknown(one.name) };
      const { state } = printer.snapshot.job;
      const entry = (await ctx.book.log(one.id)).find(
        ({ condition, raisedAt }) =>
          condition === (pausing ? 'print_paused' : 'print_cancelled') && raisedAt >= outcome.at,
      );
      if (entry?.failed === true) {
        const text = prints.failed(one.name, entry.message ?? '');
        return { ...one, state: 'failed' as const, text };
      }
      const same = samePrint(one.print, printKey(printer, runOn(printer, runs)));
      if (pausing && same && state === 'paused') {
        const by = ctx.now.toISOString();
        return { ...one, state: 'done' as const, text: prints.paused(one.name), by };
      }
      if (same && (state === 'printing' || state === 'paused')) return one;
      if (printer.snapshot.connection !== 'online') return one;
      return pausing
        ? { ...one, state: 'failed' as const, text: prints.ended(one.name) }
        : { ...one, state: 'done' as const, text: prints.cancelled(one.name) };
    }),
  );
  const next = resultOf({ ...outcome, printers }, ctx);
  return next.state === 'waiting' ? null : next;
}

/** Asks whether a name means the print on a printer or work of the same name. */
async function printOrWork(
  action: 'pause' | 'resume',
  input: PrintsInput,
  work: { words: string; id: string; label: string },
  ctx: CommandContext,
): Promise<Resolution> {
  const { texts } = ctx;
  const [printer] = await named(input, ctx);
  const text = texts.unclear(
    work.words,
    action === 'pause' ? texts.work.whatToPause : texts.work.whatToResume,
  );
  const what = { words: work.words, names: [] };
  const things = [{ what, queue: null }];
  const draft: Draft =
    action === 'pause'
      ? { action: 'pause_work', things, until: null }
      : { action: 'resume_work', things };
  const print = texts.work.asPrint(printer?.printer.name ?? work.words);
  return {
    kind: 'ask',
    text,
    rows: answers(
      ctx,
      [
        { label: print, do: { do: 'set', patch: { work: null } } },
        {
          label: work.label,
          do: { do: 'become', draft, patch: { things: [{ what: { id: work.id }, queue: null }] } },
        },
      ],
      null,
    ),
  };
}

/** Pausing and resuming: one card for all the printers named. */
function togetherWith(action: 'pause' | 'resume'): ActionHandler<PrintDraft, PrintsInput> {
  return {
    async start(draft, ctx) {
      const printers = await start(action, draft.printers, ctx);
      const [only] = draft.printers;
      if (only === undefined || draft.printers.length > 1) return { printers };
      const work = await alsoWork(only, ctx);
      const other = work && { words: only.words, id: work.id, label: work.label };
      return { printers, work: other };
    },
    typed: (input, answer, ctx) => typed(action, input, answer, ctx),
    settle,
    holds,

    async resolve(input, ctx) {
      const { prints } = ctx.texts;
      if (input.work != null) return printOrWork(action, input, input.work, ctx);
      const atChange = action === 'resume' && ctx.person.permissions.has('prints.start');
      const refused = atChange ? null : lacks(ctx, 'prints.pause');
      const question = refused ?? (await which(input, ctx));
      if (question !== null) return question;
      const targets = (await named(input, ctx)).map((target) => ({
        ...target,
        why: refusal(action, target.printer, target.run, ctx),
      }));
      const able = targets.filter(({ why }) => why === null);
      const cannot = targets.flatMap(({ printer, why }) =>
        why === null ? [] : [prints.refused(printer.name, why)],
      );
      if (able.length === 0) return { kind: 'refuse', text: cannot.join('\n') };
      const heats = able.some(({ printer }) =>
        printer.snapshot.heaters.some(
          ({ id, target }) => id.startsWith('extruder') && target === 0,
        ),
      );
      const one = action === 'pause' ? prints.pauseOne : prints.resumeOne;
      const many = action === 'pause' ? prints.pauseMany : prints.resumeMany;
      const [first] = able;
      const lines =
        able.length === 1 && first !== undefined
          ? [one(first.printer.name, sentence(first.printer, first.run, ctx))]
          : [
              many(able.length),
              ...able.map(({ printer, run }) => `${printer.name}: ${printed(printer, run, ctx)}`),
            ];
      if (action === 'resume' && heats) lines.push(prints.heats);
      return {
        kind: 'card',
        text: [...lines, ...cannot].join('\n'),
        same: JSON.stringify(able.map(({ printer, run }) => printKey(printer, run))),
        rows: yesOrNo(ctx, prints[action]),
      };
    },

    async run(input, _how, ctx) {
      const targets = (await named(input, ctx))
        .filter(({ printer, run }) => refusal(action, printer, run, ctx) === null)
        .map(({ printer, run }) => ({ printer, print: printKey(printer, run) }));
      return resultOf(await send(action, targets, false, ctx), ctx);
    },

    ...(action === 'resume' ? {} : { undo }),
  };
}

/** Goes on with the prints a pause stopped, as long as that same pause lasts. */
async function undo(stored: unknown, ctx: CommandContext): Promise<RunResult> {
  const { pauseOver } = ctx.texts;
  const paused = (stored as PrintsOutcome).printers.filter(({ state }) => state === 'done');
  const [all, runs] = await Promise.all([ctx.book.printers(), ctx.book.openRuns()]);
  const lasts = ({ id, print, by }: (typeof paused)[number]) => {
    const printer = all.find((one) => one.id === id);
    return (
      printer !== undefined &&
      samePrint(print, printKey(printer, runOn(printer, runs))) &&
      samePause(printer, by, ctx.now)
    );
  };
  const over = paused.filter((one) => !lasts(one)).map(({ name }) => name);
  const targets = paused
    .filter(lasts)
    .map(({ id, name, print }) => ({ printer: { id, name }, print }));
  if (targets.length === 0) return { state: 'failed', text: pauseOver(over), outcome: stored };
  const result = resultOf(await send('resume', targets, false, ctx), ctx);
  return over.length === 0 ? result : { ...result, text: `${result.text}\n${pauseOver(over)}` };
}

export const pausePrint = togetherWith('pause');
export const resumePrint = togetherWith('resume');

/** Cancelling: a pause first, then a second question while the print stands (bot commands spec). */
export const cancelPrint: ActionHandler<PrintDraft, PrintsInput> = {
  start: async (draft, ctx) => ({ printers: await start('cancel', draft.printers, ctx) }),
  typed: (input, answer, ctx) => typed('cancel', input, answer, ctx),
  settle,
  holds,

  async resolve(input, ctx) {
    const { prints } = ctx.texts;
    const refused = lacks(ctx, 'prints.cancel');
    if (refused !== null) return refused;
    if (input.printers.length > 1) return { kind: 'refuse', text: prints.oneCancel };
    const question = await which(input, ctx);
    if (question !== null) return question;
    const [target] = await named(input, ctx);
    if (target === undefined) return { kind: 'refuse', text: prints.oneCancel };
    const { printer, run } = target;
    const why = refusal('cancel', printer, run, ctx);
    if (why !== null) {
      return {
        kind: 'refuse',
        text: prints.refused(printer.name, why),
        passing: why !== 'no_print',
      };
    }
    const print = printKey(printer, run);
    const { paused } = input;
    // The pause this cancel made; somebody may have gone on with the print since, or paused it anew.
    const own =
      paused !== undefined &&
      samePrint(paused.print, print) &&
      samePause(printer, paused.by, ctx.now);
    if (printer.snapshot.job.state === 'paused' || own) {
      return {
        kind: 'card',
        text: [
          prints.pausedNow(printer.name),
          ...(printer.passes == null ? [] : [prints.stopsPasses(passOf(printer.passes, ctx))]),
        ].join('\n'),
        same: JSON.stringify([print, 'paused', ...(own ? [] : [printer.pausedSince ?? ''])]),
        rows: [
          [{ label: prints.goOn, do: { do: 'run', how: 'resume' } }],
          [{ label: prints.cancel, danger: true, do: { do: 'run', how: 'cancel' } }],
        ],
        ...(own ? { remindMs: REMIND_MS } : {}),
      };
    }
    return (
      lacks(ctx, 'prints.pause') ?? {
        kind: 'card',
        text: prints.pauseFirst(printer.name, sentence(printer, run, ctx)),
        same: JSON.stringify([print]),
        rows: yesOrNo(ctx, prints.pause),
      }
    );
  },

  async run(input, how, ctx) {
    const action = how === 'cancel' || how === 'resume' ? how : 'pause';
    const targets = (await named(input, ctx)).map(({ printer, run }) => ({
      printer,
      print: printKey(printer, run),
    }));
    const result = resultOf(await send(action, targets, action === 'pause', ctx), ctx);
    // The print still stands, so its person can answer once more.
    return action !== 'pause' && result.state === 'failed' ? { ...result, state: 'kept' } : result;
  },
};
