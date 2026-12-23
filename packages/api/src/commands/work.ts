import {
  type CommandPermission,
  clockAt,
  type Draft,
  type Language,
  localDate,
  localToInstant,
  type Named,
  type WorkThing,
} from '@plastic-barrel/core';
import type { BookQueue, FarmBook } from './book.ts';
import { answers, type Picked, pick, yesOrNo } from './choose.ts';
import {
  type ActionHandler,
  type Button,
  type CommandContext,
  lacks,
  type Resolution,
  type RunResult,
} from './model.ts';
import { placeOf, queueNames } from './queue-names.ts';

type PauseDraft = Extract<Draft, { action: 'pause_work' }>;
type ResumeDraft = Extract<Draft, { action: 'resume_work' }>;
type Kind = 'queue' | 'row' | 'part' | 'product' | 'order' | 'printer';

/** A thing of work a word may mean; its id carries the kind, so that ids of all kinds go together. */
interface Item {
  id: string;
  names: string[];
  label: string;
}

interface WorkInput {
  things: { what: Picked; queue: Picked | null }[];
  until: string | null;
}

/** One thing to pause or resume, as the routes take it. */
interface Target {
  kind: Exclude<Kind, 'printer'>;
  id: string;
  text: string;
  /** Set while it is paused: when that pause began. */
  pausedAt: string | null;
  pausedUntil: string | null;
  /** What pausing it takes. */
  needs: CommandPermission;
}

interface WorkOutcome {
  targets: Pick<Target, 'kind' | 'id' | 'text' | 'pausedAt'>[];
}

const idOf = (kind: Kind, id: string) => `${kind}:${id}`;

function readId(id: string): { kind: Kind; id: string } {
  const at = id.indexOf(':');
  return { kind: id.slice(0, at) as Kind, id: id.slice(at + 1) };
}

async function queuesOf(book: FarmBook): Promise<BookQueue[]> {
  const lists = await Promise.all((await book.locations()).map(({ id }) => book.queuesAt(id)));
  return lists.flat();
}

/** Everything a word may mean here: parts, products, queues, orders and, for its print, a printer. */
async function itemsOf(ctx: CommandContext): Promise<Item[]> {
  const { book, texts } = ctx;
  const [parts, products, queues, active, paused, printers] = await Promise.all([
    book.parts(),
    book.products(),
    queuesOf(book),
    book.orders('active'),
    book.orders('paused'),
    book.printers(),
  ]);
  const plain = (kind: Kind, list: { id: string; name: string }[], label: (n: string) => string) =>
    list.map(({ id, name }) => ({ id: idOf(kind, id), names: [name], label: label(name) }));
  return [
    ...plain('part', parts, texts.work.asPart),
    ...plain('product', products, texts.work.asProduct),
    ...(await Promise.all(
      queues.map(async (queue) => ({
        id: idOf('queue', queue.id),
        names: queueNames(texts)(queue),
        label: texts.work.asQueue(await placeOf(queue, ctx)),
      })),
    )),
    ...plain('order', [...active, ...paused], texts.work.asOrder),
    ...plain('printer', printers, texts.work.asPrint),
  ];
}

/** Whether a word that names a printer is also the name of work. */
export async function alsoWork(
  named: Named,
  ctx: CommandContext,
): Promise<{ id: string; label: string } | null> {
  const items = (await itemsOf(ctx)).filter(({ id }) => readId(id).kind !== 'printer');
  const found = pick({ ...named, names: [] }, items, ({ names }) => names);
  if (!('id' in found)) return null;
  return items.find(({ id }) => id === found.id) ?? null;
}

async function start(things: readonly WorkThing[], ctx: CommandContext) {
  const { book } = ctx;
  const items = await itemsOf(ctx);
  const queues = await queuesOf(book);
  const parts = items.filter(({ id }) => readId(id).kind === 'part');
  return things.map(({ what, queue }) => ({
    what: pick(what, queue === null ? items : parts, ({ names }) => names),
    queue: queue === null ? null : pick(queue, queues, queueNames(ctx.texts)),
  }));
}

/** Asks what the first unclear word means; null when all are clear. */
async function which(
  action: 'pause_print' | 'resume_print',
  input: WorkInput,
  ctx: CommandContext,
): Promise<Resolution | null> {
  const { texts } = ctx;
  const question = action === 'pause_print' ? texts.work.whatToPause : texts.work.whatToResume;
  const items = await itemsOf(ctx);
  for (const [at, thing] of input.things.entries()) {
    const set = (label: string, change: Partial<typeof thing>): Button => ({
      label,
      do: {
        do: 'set',
        patch: { things: input.things.with(at, { ...thing, ...change }) },
      },
    });
    const unclear = 'id' in thing.what ? thing.queue : thing.what;
    if (unclear === null || 'id' in unclear) continue;
    const ofQueue = unclear === thing.queue;
    const ask = ofQueue ? texts.rows.whichQueue : question;
    const text = (unclear.known ? texts.unclear : texts.unknown)(unclear.words, ask);
    const labels = new Map(items.map(({ id, label }) => [id, label]));
    const names = new Map(items.map(({ id, names }) => [id, names[0] ?? '']));
    const choices = unclear.options.flatMap((id): Button[] => {
      const label = labels.get(ofQueue ? idOf('queue', id) : id);
      if (label === undefined) return [];
      if (ofQueue) return [set(label, { queue: { id } })];
      if (readId(id).kind !== 'printer') return [set(label, { what: { id } })];
      const printers = [{ words: names.get(id) ?? '', names: [] }];
      return [{ label, do: { do: 'become', draft: { action, printers }, patch: { work: null } } }];
    });
    const typing = { what: 'name', label: texts.somethingElse, text } as const;
    return { kind: 'ask', text, rows: answers(ctx, choices, typing) };
  }
  // One word may name a printer alone, with a model taking it for work.
  const [only] = input.things;
  const picked = only !== undefined && 'id' in only.what ? readId(only.what.id) : null;
  if (picked?.kind !== 'printer') return null;
  const item = items.find(({ id }) => id === idOf('printer', picked.id));
  const printers = [{ words: item?.names[0] ?? '', names: [] }];
  const choice: Button = {
    label: item?.label ?? '',
    recommended: true,
    do: { do: 'become', draft: { action, printers }, patch: { work: null } },
  };
  return { kind: 'ask', text: question, rows: answers(ctx, [choice], null) };
}

/** The things named, each once, with the pauses in force on them. */
async function targetsOf(
  input: WorkInput,
  ctx: CommandContext,
): Promise<{ targets: Target[]; missing: string[] }> {
  const { book, texts } = ctx;
  const [pauses, queues, items] = await Promise.all([book.pauses(), queuesOf(book), itemsOf(ctx)]);
  const paused = new Map((await book.orders('paused')).map((order) => [order.id, order.pausedAt]));
  const targets = new Map<string, Target>();
  const missing: string[] = [];
  const add = (kind: Target['kind'], id: string, text: string, needs: CommandPermission) => {
    const pause = pauses.find((one) => one.kind === kind && one.targetId === id);
    const orderAt = paused.has(id) ? (paused.get(id) ?? '') : null;
    const pausedAt = kind === 'order' ? orderAt : (pause?.at ?? null);
    const pausedUntil = pause?.until ?? null;
    targets.set(idOf(kind, id), { kind, id, text, needs, pausedAt, pausedUntil });
  };
  for (const { what, queue } of input.things) {
    if (!('id' in what)) continue;
    const { kind, id } = readId(what.id);
    const name = items.find((item) => item.id === what.id)?.names[0] ?? '';
    if (queue !== null && 'id' in queue) {
      const at = queues.find((one) => one.id === queue.id);
      if (at === undefined) continue;
      const place = await placeOf(at, ctx);
      const rows = at.rows.filter((row) => !row.done && id in row.targets);
      if (rows.length === 0) missing.push(texts.work.noRow(name, place));
      for (const row of rows) add('row', row.id, texts.work.row(name, place), 'queues.rows');
    } else if (kind === 'queue') {
      const at = queues.find((one) => one.id === id);
      if (at !== undefined) {
        add('queue', id, texts.work.queue(await placeOf(at, ctx)), 'queues.manage');
      }
    } else if (kind === 'order') {
      add('order', id, texts.work.order(name), 'orders.manage');
    } else if (kind === 'part' || kind === 'product') {
      add(kind, id, texts.work[kind](name), 'queues.rows');
    }
  }
  return { targets: [...targets.values()], missing };
}

const textsOf = (targets: readonly { text: string }[]) => [
  ...new Set(targets.map(({ text }) => text)),
];

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The instant a local day begins, or a local time, in the person's zone. */
function untilOf(until: string | null, ctx: CommandContext): Date | null {
  if (until === null) return null;
  const [day = '', time = '00:00'] = until.split('T');
  return localToInstant(day, time, ctx.timeZone);
}

const LOCALES: Record<Language, string> = { en: 'en-GB', uk: 'uk-UA' };

/** "Mon 28 Dec, 00:00" in the person's zone and language. */
export function dayAndTime(at: Date, ctx: CommandContext): string {
  const timeZone = ctx.timeZone;
  const year = localDate(at, timeZone).slice(0, 4) !== localDate(ctx.now, timeZone).slice(0, 4);
  const day = new Intl.DateTimeFormat(LOCALES[ctx.language], {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(year ? { year: 'numeric' } : {}),
  });
  return `${day.format(at).replace(/^(\p{L}+),/u, '$1')}, ${clockAt(at, timeZone)}`;
}

/** Whether a pause of the target would change nothing. */
const already = (target: Target, until: Date | null) =>
  target.pausedAt !== null &&
  (target.kind === 'order' || target.pausedUntil === (until?.toISOString() ?? null));

/** Lets the targets go on, and names those of another pause and those the farm refused. */
async function letGo(
  wanted: WorkOutcome['targets'],
  ctx: CommandContext,
  over: WorkOutcome['targets'] = [],
): Promise<RunResult> {
  const { movedOn, notDone, pauseOver, work } = ctx.texts;
  const gone: WorkOutcome['targets'] = [];
  const kept: WorkOutcome['targets'] = [];
  for (const target of wanted) {
    const { status } = await ctx.act(
      target.kind === 'order'
        ? { method: 'POST', url: `/api/orders/${target.id}/resume` }
        : { method: 'DELETE', url: `/api/pauses/${target.kind}/${target.id}` },
    );
    (status < 300 ? gone : kept).push(target);
  }
  const outcome: WorkOutcome = { targets: gone };
  const ended = over.length === 0 ? [] : [pauseOver(textsOf(over))];
  if (gone.length === 0) {
    const text = kept.length === 0 && over.length > 0 ? ended.join('') : movedOn;
    return { state: 'failed', text, outcome };
  }
  const refused = kept.length === 0 ? [] : [notDone(textsOf(kept))];
  const text = [work.resumed(textsOf(gone)), ...refused, ...ended].join('\n');
  return { state: 'done', text, outcome };
}

const typed = async (input: WorkInput, answer: number | Named, ctx: CommandContext) => {
  if (typeof answer === 'number') return null;
  const at = input.things.findIndex(
    ({ what, queue }) => !('id' in what) || (queue !== null && !('id' in queue)),
  );
  const thing = input.things[at];
  if (thing === undefined) return null;
  const ofQueue = 'id' in thing.what;
  const queue = ofQueue
    ? pick(answer, await queuesOf(ctx.book), queueNames(ctx.texts))
    : thing.queue;
  const what = ofQueue
    ? thing.what
    : ((await start([{ what: answer, queue: null }], ctx))[0]?.what ?? thing.what);
  return { ...input, things: input.things.with(at, { what, queue }) };
};

/** Pausing a part, a product, a queue, a part in one queue, or an order (bot commands spec). */
export const pauseWork: ActionHandler<PauseDraft, WorkInput> = {
  start: async (draft, ctx) => ({ things: await start(draft.things, ctx), until: draft.until }),
  typed,

  async resolve(input, ctx) {
    const { work, prints } = ctx.texts;
    const question = await which('pause_print', input, ctx);
    if (question !== null) return question;
    const { targets, missing } = await targetsOf(input, ctx);
    const refused = lacks(ctx, ...targets.map(({ needs }) => needs));
    if (refused !== null) return refused;
    const until = untilOf(input.until, ctx);
    if (until !== null && until <= ctx.now) {
      return { kind: 'refuse', text: work.passed(dayAndTime(until, ctx)) };
    }
    const open = targets.filter((target) => !already(target, until));
    const notes = [
      ...missing,
      ...targets
        .filter((target) => already(target, until))
        .map(({ text }) => work.alreadyPaused(capital(text))),
    ];
    if (open.length === 0) return { kind: 'refuse', text: notes.join('\n') };
    const orders = open.filter(({ kind }) => kind === 'order').length;
    const end = until === null || orders === open.length ? null : dayAndTime(until, ctx);
    const lines = [work.pause(textsOf(open), end), work.printsFinish];
    if (until !== null && orders > 0) lines.push(work.orderNoEnd);
    return {
      kind: 'card',
      text: [...lines, ...notes].join('\n'),
      same: JSON.stringify([
        input.until,
        open.map(({ kind, id, pausedAt }) => [kind, id, pausedAt]),
      ]),
      rows: yesOrNo(ctx, prints.pause),
    };
  },

  async run(input, _how, ctx) {
    const { movedOn, notDone, prints, work } = ctx.texts;
    const until = untilOf(input.until, ctx);
    const { targets } = await targetsOf(input, ctx);
    const done: WorkOutcome['targets'] = [];
    const refused: Target[] = [];
    for (const target of targets.filter((one) => !already(one, until))) {
      const { kind, id, text } = target;
      const { status, body } = await ctx.act(
        kind === 'order'
          ? { method: 'POST', url: `/api/orders/${id}/pause` }
          : {
              method: 'PUT',
              url: `/api/pauses/${kind}/${id}`,
              body: { until: until?.toISOString() ?? null },
            },
      );
      const { at, pausedAt } = (body ?? {}) as { at?: string; pausedAt?: string };
      if (status < 300) done.push({ kind, id, text, pausedAt: at ?? pausedAt ?? '' });
      else refused.push(target);
    }
    const outcome: WorkOutcome = { targets: done };
    if (done.length === 0) return { state: 'failed', text: movedOn, outcome };
    const timed = done.some(({ kind }) => kind !== 'order') && until !== null;
    const lines = [work.paused(textsOf(done), timed ? dayAndTime(until, ctx) : null)];
    if (refused.length > 0) lines.push(notDone(textsOf(refused)));
    return { state: 'done', text: lines.join('\n'), outcome, undo: prints.resume };
  },

  async undo(stored, ctx) {
    const { targets } = stored as WorkOutcome;
    const ofOrders = targets.some(({ kind }) => kind === 'order');
    const [pauses, orders] = await Promise.all([
      ctx.book.pauses(),
      ofOrders ? ctx.book.orders('paused') : [],
    ]);
    const lasts = ({ kind, id, pausedAt }: (typeof targets)[number]) =>
      kind === 'order'
        ? orders.some((one) => one.id === id && one.pausedAt === pausedAt)
        : pauses.some((one) => one.kind === kind && one.targetId === id && one.at === pausedAt);
    return letGo(
      targets.filter(lasts),
      ctx,
      targets.filter((one) => !lasts(one)),
    );
  },
};

/** Letting go on what a pause stopped. */
export const resumeWork: ActionHandler<ResumeDraft, WorkInput> = {
  start: async (draft, ctx) => ({ things: await start(draft.things, ctx), until: null }),
  typed,

  async resolve(input, ctx) {
    const { work, prints } = ctx.texts;
    const question = await which('resume_print', input, ctx);
    if (question !== null) return question;
    const { targets, missing } = await targetsOf(input, ctx);
    const refused = lacks(ctx, ...targets.map(({ needs }) => needs));
    if (refused !== null) return refused;
    const paused = targets.filter(({ pausedAt }) => pausedAt !== null);
    const notes = [
      ...missing,
      ...targets
        .filter(({ pausedAt }) => pausedAt === null)
        .map(({ text }) => work.notPaused(capital(text))),
    ];
    if (paused.length === 0) return { kind: 'refuse', text: notes.join('\n') };
    return {
      kind: 'card',
      text: [work.resume(textsOf(paused)), ...notes].join('\n'),
      same: JSON.stringify(paused.map(({ kind, id, pausedAt }) => [kind, id, pausedAt])),
      rows: yesOrNo(ctx, prints.resume),
    };
  },

  async run(input, _how, ctx) {
    const { targets } = await targetsOf(input, ctx);
    return letGo(
      targets.filter(({ pausedAt }) => pausedAt !== null),
      ctx,
    );
  },
};
