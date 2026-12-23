import {
  by,
  cutLines,
  FACTS_MAX,
  type FactContext,
  hidden,
  line,
  moment,
  noteLine,
  starter,
  weight,
  when,
} from './common.ts';

/** What a printer, or one of its tools, has loaded. */
interface LoadedFacts {
  empty?: { since: string } | null;
  untracked?: unknown;
  spool: {
    material: string;
    colour: string;
    remainingG: number | null;
    /** Grams left as Spoolman has them, where the farm corrects them; null or left out otherwise. */
    spoolmanG?: number | null;
    filamentName: string | null;
    vendor: string | null;
  } | null;
}

/** What the text needs of a printer from `GET /api/printers`. */
export interface PrinterFacts extends LoadedFacts {
  id: string;
  name: string;
  location: { id: string; name: string };
  place: { name: string; row: number; column: number } | null;
  mode: string;
  needsCheck: { reason: string } | null;
  state: string;
  snapshot: {
    stateMessage: string | null;
    job: { progress: number | null; pauseCause: string | null; message: string | null };
  };
  remainingS: number | null;
  endsAt: string | null;
  /** The pass under way of a file that prints its plate several times. */
  passes?: {
    number: number;
    planned: number | null;
    progress: number | null;
    endsAt: string | null;
  } | null;
  waitingSince: string | null;
  coolingUntil: string | null;
  /** What each tool holds, on a printer that keeps a spool per tool. */
  tools?: readonly (LoadedFacts & { tool: number })[];
  filamentOut?: boolean;
  manualBy?: { name: string | null; since: string } | null;
  repair?: { since: string; name: string | null; reasons: string[]; note: string | null } | null;
  warnings: { condition: string; severity: string; subject: string | null }[];
}

/** An open run from `GET /api/print-runs?open=true`. */
export interface OpenRunFacts {
  printerId: string | null;
  plate: { name: string } | null;
  path: string | null;
  state: string;
  startedByName: string | null;
  source: string;
}

export interface PrintersInput {
  printers: readonly PrinterFacts[];
  runs: readonly OpenRunFacts[];
  /** `GET /api/scheduler/mode`. */
  mode: { mode: string; changedAt: string | null; changedBy: string | null } | null;
  /** The decisions of `GET /api/scheduler/next`. */
  next: readonly {
    printerId: string;
    sentence: string;
    clearedAt: string | null;
    /** What it starts; null when it starts nothing. */
    start?: { plateName: string | null } | null;
  }[];
  /** `GET /api/hold`. */
  hold: { note: string; setBy: string; startedAt: string; endsAt: string | null } | null;
  /** The printers of `GET /api/print-blocks` with the stretches their blocks cover. */
  blocked: readonly {
    name: string;
    stretches: readonly { from: string; to: string | null; notes: readonly string[] }[];
  }[];
}

const STATES: Record<string, string> = {
  idle: 'free',
  printing: 'printing',
  heating: 'heating',
  paused: 'paused in the middle of a print',
  awaiting_clear: 'finished, its plate waits on the bed for a person to clear it',
  error: 'stopped with an error',
  offline: 'offline, the farm cannot reach it',
  out_of_service: 'out of service',
};

/** Run states before the first layer. */
const STARTING = new Set(['waiting_for_power', 'uploading', 'preheating', 'starting']);

const PAUSES: Record<string, string> = {
  runout: 'the filament ran out',
  jam: 'the filament is jammed',
};

function words(code: string): string {
  return code.replaceAll('_', ' ');
}

/** A file's name without its folders and extension. */
function fileName(path: string): string {
  return line((path.split('/').at(-1) ?? path).replace(/\.(gcode|3mf|gco|g)$/i, ''), 120);
}

/** What a run prints: the plate's name, else the file's. */
export function printed(run: { plate: { name: string } | null; path: string | null }): string {
  if (run.plate !== null) return `"${line(run.plate.name, 120)}"`;
  return run.path === null ? 'an unknown file' : `"${fileName(run.path)}"`;
}

function loaded(printer: PrinterFacts): string {
  if (printer.filamentOut === true) return 'no filament in it, it ran out';
  const tools = printer.tools ?? [];
  if (tools.length === 0) return holds(printer);
  return tools.map((tool) => `T${tool.tool}: ${holds(tool)}`).join(', ');
}

function holds({ spool, untracked, empty }: LoadedFacts): string {
  if (untracked != null) return 'loaded filament is not tracked';
  if (empty != null) return 'empty';
  if (spool === null) return 'loaded filament unknown';
  const { material, colour, remainingG, filamentName, vendor } = spool;
  const name = [vendor, filamentName].filter((part) => part !== null).join(' ');
  const counted = spool.spoolmanG ?? null;
  const other =
    remainingG !== null && counted !== null && Math.round(counted) !== Math.round(remainingG)
      ? ` (Spoolman counts ${weight(counted)})`
      : '';
  const left = remainingG === null ? 'weight left unknown' : `${weight(remainingG)} left${other}`;
  return `loaded ${material}, ${colour}${name === '' ? '' : ` (${line(name, 80)})`}, ${left}`;
}

function passText(pass: NonNullable<PrinterFacts['passes']>, ctx: FactContext): string {
  const { number, planned, progress, endsAt } = pass;
  return [
    `pass ${number}${planned === null ? '' : ` of ${planned}`} of a file that repeats the plate`,
    ...(progress === null ? [] : [`${Math.round(progress * 100)}% of the pass done`]),
    ...(endsAt === null ? [] : [`it ends ${when(endsAt, ctx)}`]),
  ].join(', ');
}

function doing(printer: PrinterFacts, run: OpenRunFacts | undefined, ctx: FactContext): string[] {
  const { state, snapshot } = printer;
  if (run !== undefined && STARTING.has(run.state)) {
    return [`starting ${printed(run)} (${words(run.state)})`];
  }
  const parts = [STATES[state] ?? words(state)];
  if (state === 'printing' || state === 'paused' || state === 'heating') {
    if (run !== undefined) {
      const who = starter(run, ctx);
      parts.push(`prints ${printed(run)}${who === null ? '' : `, started by ${who}`}`);
      if (printer.passes != null) {
        parts.push(passText(printer.passes, ctx));
      } else if (snapshot.job.progress !== null) {
        parts.push(`${Math.round(snapshot.job.progress * 100)}% done`);
      }
    }
    if (state === 'paused') {
      const cause = snapshot.job.pauseCause;
      parts.push(cause === null ? 'waits for a person' : (PAUSES[cause] ?? words(cause)));
    } else if (run !== undefined) {
      const end = printer.endsAt === null ? null : when(printer.endsAt, ctx);
      if (printer.passes == null) parts.push(end === null ? 'end unknown' : `ends ${end}`);
      else if (end !== null) parts.push(`the last pass ends ${end}`);
      else if (printer.passes.planned === null) parts.push('the number of passes is open');
    }
  }
  if (state === 'awaiting_clear' && printer.waitingSince !== null) {
    parts.push(`waits since ${when(printer.waitingSince, ctx)}`);
  }
  if (printer.coolingUntil !== null) {
    parts.push(`the plate cools until ${when(printer.coolingUntil, ctx)}`);
  }
  if (state === 'error' && snapshot.stateMessage !== null) {
    parts.push(
      `the printer says: ${line(ctx.clean?.(snapshot.stateMessage) ?? snapshot.stateMessage)}`,
    );
  }
  return parts;
}

/** Why the farm starts nothing on the printer by itself, apart from what it does now. */
function heldBack(printer: PrinterFacts, ctx: FactContext): string[] {
  const parts: string[] = [];
  if (printer.needsCheck !== null) {
    parts.push(
      `needs a check by a person before the next print (${words(printer.needsCheck.reason)})`,
    );
  }
  if (printer.mode === 'manual') {
    const set = printer.manualBy;
    const since = set == null ? '' : ` since ${moment(set.since, ctx)}${by(set.name, ctx)}`;
    parts.push(`manual mode${since}: the scheduler starts nothing on it`);
  }
  if (printer.mode === 'out_of_service') {
    const repair = printer.repair;
    const why =
      repair == null
        ? ''
        : ` since ${moment(repair.since, ctx)}${repair.reasons.length === 0 ? '' : `, ${repair.reasons.map(words).join(', ')}`}${repair.note === null ? '' : `, note: ${noteLine(repair.note, ctx)}`}`;
    parts.push(`out of service${why}`);
  }
  if (printer.warnings.length > 0) {
    parts.push(
      `warnings: ${[...new Set(printer.warnings.map((w) => words(w.condition)))].join(', ')}`,
    );
  }
  return parts;
}

/**
 * What the printer starts next. The scheduler's sentence may tell who comes and which spool is in, and
 * the time of the clearing when they come, so a reader without people or the stock gets the plate
 * alone. A scheduler outside the farm writes its own sentence, so it is cleaned like a note.
 */
function startsNext(next: PrintersInput['next'][number], ctx: FactContext): string[] {
  if (hidden(ctx, 'production')) return [];
  const cleared =
    next.clearedAt === null || hidden(ctx, 'people')
      ? ''
      : `after it is cleared ${when(next.clearedAt, ctx)}: `;
  if (hidden(ctx, 'people') || hidden(ctx, 'stock')) {
    const plate = next.start?.plateName;
    return plate == null ? [] : [`next: ${cleared}"${line(plate, 120)}"`];
  }
  return [`next: ${cleared}${line(ctx.note?.(next.sentence) ?? next.sentence, 400)}`];
}

/** One printer in one line. */
export function printerLine(printer: PrinterFacts, input: PrintersInput, ctx: FactContext): string {
  const run = input.runs.find((one) => one.printerId === printer.id && one.state !== 'ended');
  const next = input.next.find((one) => one.printerId === printer.id);
  const place = printer.place === null ? '' : `, ${printer.place.name}`;
  const parts = [
    ...(printer.mode === 'out_of_service' ? [] : doing(printer, run, ctx)),
    ...heldBack(printer, ctx),
    ...(hidden(ctx, 'stock') ? [] : [loaded(printer)]),
    ...(next === undefined ? [] : startsNext(next, ctx)),
  ];
  return `- ${printer.name} (${printer.location.name}${place}): ${parts.join('; ')}`;
}

/** Every printer now, and what keeps the farm from starting or clearing. */
export function printersText(input: PrintersInput, ctx: FactContext): string {
  const { printers, mode, hold } = input;
  const head: string[] = [];
  if (mode !== null) {
    const changed =
      mode.changedAt === null
        ? ''
        : ` since ${moment(mode.changedAt, ctx)}${by(mode.changedBy, ctx)}`;
    head.push(
      mode.mode === 'on'
        ? `Automatic starts are on${changed}.`
        : `Automatic starts are off${changed}: the scheduler starts nothing, people start prints.`,
    );
  }
  if (hold !== null) {
    const until =
      hold.endsAt === null ? 'until someone ends it' : `until ${when(hold.endsAt, ctx)}`;
    head.push(
      `Nobody clears plates now (clearing hold${by(hold.setBy, ctx, ' by ')} since ${moment(hold.startedAt, ctx)}, ${until}): ${noteLine(hold.note, ctx)}`,
    );
  }
  for (const { name, stretches } of input.blocked) {
    const next = stretches[0];
    if (next === undefined) continue;
    const to = next.to === null ? 'until someone removes the block' : `to ${when(next.to, ctx)}`;
    const why = next.notes.filter((note) => note !== '').map((note) => noteLine(note, ctx));
    head.push(
      `No prints on ${name} from ${when(next.from, ctx)} ${to}${why.length === 0 ? '' : `: ${why.join('; ')}`}`,
    );
  }
  const idle = printers.filter((p) => p.state === 'idle' && p.mode !== 'out_of_service');
  const blockedNow = new Set(
    input.blocked
      .filter(({ stretches }) =>
        stretches.some(
          ({ from, to }) => new Date(from) <= ctx.now && (to === null || ctx.now < new Date(to)),
        ),
      )
      .map(({ name }) => name),
  );
  const free = idle.filter((p) => p.needsCheck === null && !blockedNow.has(p.name));
  const held = idle.filter((p) => !free.includes(p));
  const named = (some: readonly PrinterFacts[]) =>
    some.length === 0 ? '' : ` (${some.map((p) => p.name).join(', ')})`;
  const busy = printers.filter((p) => p.state === 'printing');
  head.push(
    `${printers.length} printers: ${busy.length} printing, ${free.length} free${named(free)}${held.length === 0 ? '' : `, ${held.length} idle but not to be used yet${named(held)}`}.`,
  );
  const lines = printers.map((printer) => printerLine(printer, input, ctx));
  if ([...head, ...lines].join('\n').length > FACTS_MAX) {
    // On a big farm every printer matters more than what each starts next.
    const short = { ...input, next: [] };
    const without = printers.map((printer) => printerLine(printer, short, ctx));
    head.push('What each printer starts next is left out here.');
    return cutLines(head, without, ctx.search);
  }
  return cutLines(head, lines, ctx.search);
}
