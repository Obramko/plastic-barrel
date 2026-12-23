import type { Draft } from '@plastic-barrel/core';
import type { BookOrder } from './book.ts';
import { answers, type Picked, pick, saidIn } from './choose.ts';
import {
  type ActionHandler,
  type Button,
  type CommandContext,
  lacks,
  type RunResult,
} from './model.ts';

type MadeDraft = Extract<Draft, { action: 'set_parts_made' }>;

interface MadeInput {
  part: Picked;
  count: number;
  mode: 'set' | 'add';
  order: Picked | null;
  fromWords: boolean;
  fromForwarded: boolean;
}

interface MadeOutcome {
  orderId: string;
  order: string;
  partId: string;
  part: string;
  before: number;
  after: number;
}

/** How far back a done order still takes a count. */
const DONE_DAYS = 30;

const needOf = (order: BookOrder, partId: string) =>
  order.needs.find((need) => need.partId === partId);

/** The orders a count may correct: the open ones with the part, else those done lately. */
async function ordersWith(partId: string, ctx: CommandContext): Promise<BookOrder[]> {
  const { book, now } = ctx;
  const has = (order: BookOrder) => needOf(order, partId) !== undefined;
  const open = [...(await book.orders('active')), ...(await book.orders('paused'))].filter(has);
  if (open.length > 0) return open;
  const since = new Date(now.getTime() - DONE_DAYS * 86_400_000).toISOString();
  const done = (await book.orders('done')).filter(has);
  // An order keeps no date of its end; its last print tells when it was worked on.
  const lately = await Promise.all(
    done.map(async (order) => {
      if (order.createdAt >= since) return true;
      const [last] = await book.maybe<{ createdAt: string }>(
        `/api/print-runs?orderId=${order.id}&limit=1`,
      );
      return last !== undefined && last.createdAt >= since;
    }),
  );
  return done.filter((_, at) => lately[at]);
}

const madeAfter = ({ mode, count }: MadeInput, before: number) =>
  mode === 'add' ? before + count : count;

/** What the order's state turns into with this number; null when it stays. */
function turnsInto(order: BookOrder, partId: string, after: number): 'done' | 'active' | null {
  const complete = order.needs.every(
    (need) => (need.partId === partId ? after : need.made) >= need.required + need.margin,
  );
  if (order.state === 'active' && complete) return 'done';
  return order.state === 'done' && !complete ? 'active' : null;
}

async function save(
  order: Pick<MadeOutcome, 'orderId' | 'partId'>,
  made: number,
  ctx: CommandContext,
): Promise<boolean> {
  const { status } = await ctx.act({
    method: 'PATCH',
    url: `/api/orders/${order.orderId}`,
    body: { made: { [order.partId]: made } },
  });
  return status === 200;
}

/** Correcting how many good parts an order has (bot commands spec). */
export const setPartsMade: ActionHandler<MadeDraft, MadeInput> = {
  async start(draft, ctx) {
    const { book } = ctx;
    const part = pick(draft.part, await book.parts(), ({ name }) => name);
    const from = saidIn(ctx, draft.count);
    const orders = 'id' in part ? await ordersWith(part.id, ctx) : [];
    return {
      part,
      count: draft.count,
      mode: draft.mode,
      order: draft.order === null ? null : pick(draft.order, orders, ({ name }) => name),
      fromWords: ctx.own !== '' && from === 'guessed',
      fromForwarded: from === 'forwarded',
    };
  },

  async typed(input, answer, ctx) {
    if (typeof answer === 'number') return null;
    if (!('id' in input.part)) {
      const part = pick(answer, await ctx.book.parts(), ({ name }) => name);
      return { ...input, part };
    }
    const orders = await ordersWith(input.part.id, ctx);
    return { ...input, order: pick(answer, orders, ({ name }) => name) };
  },

  async resolve(input, ctx) {
    const { book, texts } = ctx;
    const { made } = texts;
    const refused = lacks(ctx, 'orders.manage');
    if (refused !== null) {
      const names = await ctx.holders('orders.manage');
      const who = names.length === 0 ? '' : ` ${made.whoMay(names)}`;
      return { kind: 'refuse', text: `${refused.text}${who}` };
    }
    const set = (label: string, patch: Partial<MadeInput>): Button => ({
      label,
      do: { do: 'set', patch },
    });
    const parts = await book.parts();
    const picked = input.part;
    if (!('id' in picked)) {
      const text = (picked.known ? texts.unclear : texts.unknown)(picked.words, made.whichPart);
      const choices = picked.options.flatMap((id) => {
        const part = parts.find((one) => one.id === id);
        return part === undefined ? [] : [set(part.name, { part: { id } })];
      });
      const typing = { what: 'name', label: texts.somethingElse, text } as const;
      return { kind: 'ask', text, rows: answers(ctx, choices, typing) };
    }
    const part = parts.find(({ id }) => id === picked.id);
    if (part === undefined) return { kind: 'refuse', text: texts.movedOn };
    const orders = await ordersWith(part.id, ctx);
    const [first] = orders;
    if (first === undefined) return { kind: 'refuse', text: made.none(part.name) };
    const { order: named } = input;
    const chosen =
      named !== null && 'id' in named
        ? orders.find(({ id }) => id === named.id)
        : named === null && orders.length === 1
          ? first
          : undefined;
    if (chosen === undefined) {
      const fit =
        named !== null && 'options' in named && named.options.length > 0
          ? orders.filter(({ id }) => named.options.includes(id))
          : orders;
      const question = made.whichOrder(part.name, input.count);
      const text =
        named !== null && 'words' in named && !named.known
          ? texts.unknown(named.words, question)
          : question;
      const choices = fit.slice(0, 6).map((order) =>
        set(made.orderNow(order.name, needOf(order, part.id)?.made ?? 0), {
          order: { id: order.id },
        }),
      );
      const typing =
        fit.length > 6 ? ({ what: 'name', label: texts.somethingElse, text } as const) : null;
      return { kind: 'ask', text, rows: answers(ctx, choices, typing) };
    }
    const before = needOf(chosen, part.id)?.made ?? 0;
    const after = madeAfter(input, before);
    const other =
      input.mode === 'set'
        ? set(made.addInstead(input.count), { mode: 'add' })
        : set(made.setInstead(input.count), { mode: 'set' });
    if (after === before) {
      const text = made.same(part.name, chosen.name, before);
      return input.count === 0
        ? { kind: 'refuse', text }
        : { kind: 'ask', text, rows: answers(ctx, [other], null) };
    }
    const lines = [made.card(part.name, chosen.name, before, after)];
    const turns = turnsInto(chosen, part.id, after);
    if (turns !== null) lines.push(turns === 'done' ? made.willBeDone : made.willOpen);
    if (input.fromForwarded) lines.push(texts.fromForwarded(String(input.count)));
    if (input.fromWords) lines.push(texts.fromWords(input.count));
    return {
      kind: 'card',
      text: lines.join('\n'),
      same: JSON.stringify([chosen.id, part.id, before, chosen.state]),
      rows: [
        [
          { label: made.save, recommended: true, do: { do: 'run', how: 'run' } },
          other,
          { label: texts.no, do: { do: 'stop' } },
        ],
      ],
    };
  },

  async run(input, _how, ctx): Promise<RunResult> {
    const { movedOn, made } = ctx.texts;
    const failed: RunResult = { state: 'failed', text: movedOn, outcome: null };
    if (!('id' in input.part)) return failed;
    const { id: partId } = input.part;
    const orders = await ordersWith(partId, ctx);
    const named = input.order;
    const order =
      named === null ? orders[0] : orders.find(({ id }) => 'id' in named && id === named.id);
    const part = (await ctx.book.parts()).find(({ id }) => id === partId);
    if (order === undefined || part === undefined) return failed;
    const before = needOf(order, partId)?.made ?? 0;
    const after = madeAfter(input, before);
    const outcome: MadeOutcome = {
      orderId: order.id,
      order: order.name,
      partId,
      part: part.name,
      before,
      after,
    };
    if (!(await save(outcome, after, ctx))) return failed;
    const text = made.saved(part.name, order.name, after);
    return { state: 'done', text, outcome, undo: ctx.texts.rows.putBack(before) };
  },

  async undo(stored, ctx) {
    const { movedOn, made } = ctx.texts;
    const outcome = stored as MadeOutcome;
    const order = await ctx.book.read<BookOrder>(`/api/orders/${outcome.orderId}`);
    const now = needOf(order, outcome.partId)?.made ?? 0;
    if (now !== outcome.after) {
      return { state: 'failed', text: made.changedSince(now), outcome };
    }
    if (!(await save(outcome, outcome.before, ctx))) {
      return { state: 'failed', text: movedOn, outcome };
    }
    return {
      state: 'done',
      text: made.saved(outcome.part, outcome.order, outcome.before),
      outcome,
    };
  },
};
