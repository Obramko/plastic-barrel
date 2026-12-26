import { type Draft, matchNames, type Named } from '@plastic-barrel/core';
import type { BookFilament, BookPrinter, BookSpool } from './book.ts';
import { answers, CHOICES_MAX, yesOrNo } from './choose.ts';
import {
  askHead,
  askPrinter,
  type HeadInput,
  loadedLabel,
  loadedOn,
  pickPrinter,
  printerOf,
  spoolName,
  typedHead,
} from './heads.ts';
import {
  type ActionHandler,
  type Button,
  type CommandContext,
  lacks,
  type Resolution,
  type RunResult,
} from './model.ts';

type SpoolDraft = Extract<Draft, { action: 'set_spool' }>;

interface SpoolInput extends HeadInput {
  /** The number of the spool, which wins over the filament. */
  spool: number | null;
  /** The filaments the words fit; null when none is named, so the one on the head is meant. */
  filament: { words: string; known: boolean; ids: string[] } | null;
}

interface SpoolOutcome {
  printerId: string;
  tool: number | null;
  /** The head as the bot calls it: "Tiger, T0". */
  head: string;
  before: { id: string; label: string } | null;
  after: string;
}

/** The spools to choose from for a head, or what stands in the way of them. */
type Offer =
  | { spools: BookSpool[]; filament: string | null }
  | { ask: string }
  | { refuse: string };

const joined = (words: readonly (string | null | undefined)[]) =>
  words.filter((word) => word != null && word !== '').join(' ');

const filamentLabel = ({ vendor, material, name }: BookFilament) =>
  joined([vendor, material, name]);

/** A filament as a model gets it among the farm's names: with its colour, as people ask by that. */
export const filamentText = (filament: BookFilament): string =>
  joined([filamentLabel(filament), filament.namedColour?.name]);

async function fitting(named: Named, ctx: CommandContext): Promise<SpoolInput['filament']> {
  const [{ filaments }, colours] = await Promise.all([ctx.book.filaments(), ctx.book.colours()]);
  const others = new Map(colours.map(({ id, otherNames }) => [id, otherNames]));
  const known = filaments.flatMap((filament) => {
    const { id, name, namedColour } = filament;
    const label = filamentLabel(filament);
    const colour =
      namedColour === null ? [] : [namedColour.name, ...(others.get(namedColour.id) ?? [])];
    const texts = [name, label, filamentText(filament), [label, ...colour].join(' ')];
    return texts.map((text) => ({ id, text }));
  });
  const found = matchNames(named, known, ({ text }) => text);
  const fit = found.kind === 'one' ? [found.item] : found.kind === 'several' ? found.items : [];
  const ids = [...new Set(fit.map(({ id }) => id))];
  const words = named.words === '' ? (named.names[0] ?? '') : named.words;
  return { words, known: ids.length > 0, ids };
}

const spoolLabel = ({ id, filament }: BookSpool) => spoolName(id, filament.name);

/** The head the spool goes on: null on a printer that keeps one spool, undefined while unclear. */
function headOf(printer: BookPrinter, asked: number | null): number | null | undefined {
  const heads = (printer.tools ?? []).map(({ tool }) => tool);
  if (heads.length === 0) return asked === null || asked === 0 ? null : undefined;
  if (asked === null) return heads.length === 1 ? heads[0] : undefined;
  return heads.includes(asked) ? asked : undefined;
}

/** New ones first, then the started ones with the most left; those on another printer last. */
function byUse(a: BookSpool, b: BookSpool): number {
  const rank = ({ printer, state }: BookSpool) =>
    (printer === null ? 0 : 2) + (state === 'new' ? 0 : 1);
  return (
    rank(a) - rank(b) || (b.remainingG ?? 0) - (a.remainingG ?? 0) || Number(a.id) - Number(b.id)
  );
}

async function offer(
  input: SpoolInput,
  printer: BookPrinter,
  tool: number | null,
  ctx: CommandContext,
): Promise<Offer> {
  const { spools: texts, head } = ctx.texts;
  const place = head(printer.name, tool);
  const { configured, filaments } = await ctx.book.filaments();
  if (!configured) return { refuse: texts.noSpoolman };
  const loaded = loadedOn(printer, tool);
  const which = texts.which(place, null);

  let found: BookSpool[];
  let filament: string | null = null;
  if (input.spool !== null) {
    const id = String(input.spool);
    found = (await ctx.book.spools(id)).filter((spool) => spool.id === id);
    if (found.length === 0) return { ask: `${texts.noNumber(input.spool)} ${which}` };
  } else {
    if (input.filament?.known === false) {
      return { ask: `${texts.unknownFilament(input.filament.words)} ${which}` };
    }
    const ids = input.filament?.ids ?? (loaded?.filamentId == null ? [] : [loaded.filamentId]);
    const wanted = filaments.filter(({ id }) => ids.includes(id));
    if (wanted.length === 0) return { ask: which };
    // The search is by the name, and filaments of several makers may share it.
    const names = [...new Set(wanted.map(({ name }) => name))];
    const lists = await Promise.all(names.map((name) => ctx.book.spools(name)));
    found = [...new Map(lists.flat().map((spool) => [spool.id, spool])).values()].filter((spool) =>
      ids.includes(spool.filament.id),
    );
    filament = names.length === 1 ? (names[0] ?? null) : null;
    if (found.length === 0) return { ask: `${texts.none(names.join(', '))} ${which}` };
  }
  const others = found.filter(({ id }) => id !== loaded?.id);
  if (others.length === 0) {
    const label = loadedLabel(loaded, filaments) ?? '';
    return { refuse: texts.already(place, label, input.spool === null) };
  }
  const free = others.filter(
    (spool) => spool.printer?.printing !== true || spool.printer.id === printer.id,
  );
  const [used] = others;
  if (free.length === 0 && used !== undefined) {
    return { refuse: texts.inUse(spoolLabel(used), used.printer?.name ?? '') };
  }
  const full = free.filter(({ remainingG }) => remainingG === null || remainingG > 0);
  const spools = (full.length > 0 ? full : free).toSorted(byUse).slice(0, CHOICES_MAX);
  return { spools, filament };
}

/** What a spool's button says: its number, its filament when they differ, and what is left on it. */
function choiceLabel(spool: BookSpool, named: boolean, here: string, ctx: CommandContext): string {
  const { fresh, left, onPrinter } = ctx.texts.spools;
  const { id, state, remainingG, printer } = spool;
  const grams = remainingG === null ? null : Math.round(remainingG);
  return [
    named ? `№${id}` : spoolLabel(spool),
    ...(state === 'new' ? [fresh] : []),
    ...(grams === null ? [] : [left(grams)]),
    ...(printer === null || printer.id === here ? [] : [onPrinter(printer.name)]),
  ].join(', ');
}

/** The printer, the head and the spools offered; null when a question comes first. */
async function settled(input: SpoolInput, ctx: CommandContext) {
  const printer = await printerOf(input, ctx);
  const tool = printer === null ? undefined : headOf(printer, input.tool);
  if (printer === null || tool === undefined) return null;
  return { printer, tool, offered: await offer(input, printer, tool, ctx) };
}

/** Why the farm did not write it down. */
function refusedAs(head: string, body: unknown, ctx: CommandContext): string {
  const { code } = (body ?? {}) as { code?: string };
  if (code === 'spoolman_unreachable') return ctx.texts.spools.noAnswer;
  if (code === 'tool_spool_kept' || code === 'tool_keeps_no_spool') {
    return ctx.texts.spools.notTaken(head);
  }
  return ctx.texts.movedOn;
}

/** Writes down which spool is on a printer; the person changes it by hand. */
export const setSpool: ActionHandler<SpoolDraft, SpoolInput> = {
  async start({ printer, tool, filament, spool }, ctx) {
    // A model may take the number of a spool for the name of its filament.
    const digits = /^[№#]?\s*(\d{1,9})$/u.exec(filament?.words ?? '')?.[1];
    const number = spool ?? (digits === undefined ? null : Number(digits));
    return {
      printer: await pickPrinter(printer, ctx),
      tool,
      spool: number,
      filament: filament === null || number !== null ? null : await fitting(filament, ctx),
    };
  },

  async typed(input, answer, ctx) {
    const printer = await printerOf(input, ctx);
    if (printer === null) {
      if (typeof answer === 'number') return null;
      return { ...input, printer: await pickPrinter(answer, ctx) };
    }
    if (headOf(printer, input.tool) === undefined) {
      const tool = typedHead(answer);
      return tool === null || headOf(printer, tool) === undefined ? null : { ...input, tool };
    }
    const words = typeof answer === 'number' ? String(answer) : answer.words;
    const digits = /^[№#]?\s*(\d{1,9})$/u.exec(words)?.[1];
    if (digits !== undefined) return { ...input, spool: Number(digits), filament: null };
    if (typeof answer === 'number') return null;
    return { ...input, spool: null, filament: await fitting(answer, ctx) };
  },

  async resolve(input, ctx): Promise<Resolution> {
    const { texts } = ctx;
    const refused = lacks(ctx, 'printers.operate');
    if (refused !== null) return refused;
    const printer = await printerOf(input, ctx);
    if (printer === null) return askPrinter(input, ctx);
    const { filaments } = await ctx.book.filaments();
    const found = await settled(input, ctx);
    if (found === null) {
      const heads = (printer.tools ?? []).map(({ tool }) => tool);
      if (heads.length === 0) {
        return { kind: 'refuse', text: texts.noHead(printer.name, input.tool ?? 0) };
      }
      const holds = (tool: number) => loadedLabel(loadedOn(printer, tool), filaments);
      return askHead(input, printer.name, heads, holds, ctx);
    }
    const { tool, offered } = found;
    const head = texts.head(printer.name, tool);
    const typing = (text: string) => ({ what: 'name' as const, label: texts.somethingElse, text });
    if ('refuse' in offered) return { kind: 'refuse', text: offered.refuse };
    if ('ask' in offered) {
      return { kind: 'ask', text: offered.ask, rows: answers(ctx, [], typing(offered.ask)) };
    }
    const { spools, filament } = offered;
    const loaded = loadedOn(printer, tool);
    const label = loadedLabel(loaded, filaments);
    const now = label === null ? [] : [texts.spools.now(label)];
    const same = JSON.stringify([
      printer.id,
      tool,
      loaded?.id ?? null,
      spools.map(({ id, printer: on }) => [id, on?.id ?? null]),
    ]);
    const [only] = spools;
    if (spools.length === 1 && only !== undefined) {
      const from = only.printer;
      const takes =
        from === null || from.id === printer.id ? [] : [texts.spools.takenFrom(from.name)];
      const card = texts.spools.card(head, spoolLabel(only));
      return {
        kind: 'card',
        text: [card, ...now, ...takes].join('\n'),
        same,
        rows: yesOrNo(ctx, texts.spools.save),
      };
    }
    const which = texts.spools.which(head, filament);
    const choices = spools.map(
      (spool): Button => ({
        label: choiceLabel(spool, filament !== null, printer.id, ctx),
        do: { do: 'run', how: spool.id },
      }),
    );
    return {
      kind: 'card',
      text: [which, ...now].join('\n'),
      same,
      rows: answers(ctx, choices, typing(which)),
    };
  },

  async run(input, how, ctx): Promise<RunResult> {
    const failed = (text: string): RunResult => ({ state: 'failed', text, outcome: null });
    const found = await settled(input, ctx);
    if (found === null || !('spools' in found.offered)) return failed(ctx.texts.movedOn);
    const { printer, tool, offered } = found;
    const spool = how === 'run' ? offered.spools[0] : offered.spools.find(({ id }) => id === how);
    if (spool === undefined) return failed(ctx.texts.movedOn);
    const head = ctx.texts.head(printer.name, tool);
    const from = spool.printer === null || spool.printer.id === printer.id ? null : spool.printer;
    const { status, body } = await ctx.act({
      method: 'PUT',
      url: `/api/printers/${printer.id}/filament`,
      body: {
        spoolId: spool.id,
        ...(tool === null ? {} : { tool }),
        ...(from === null ? {} : { takeFromPrinterId: from.id }),
      },
    });
    if (status !== 200) return failed(refusedAs(head, body, ctx));
    const loaded = loadedOn(printer, tool);
    const { filaments } = await ctx.book.filaments();
    const before =
      loaded === null || loaded.id === null
        ? null
        : { id: loaded.id, label: loadedLabel(loaded, filaments) ?? '' };
    const outcome: SpoolOutcome = { printerId: printer.id, tool, head, before, after: spool.id };
    const undo =
      before === null || from !== null ? {} : { undo: ctx.texts.spools.putBack(before.id) };
    const text = ctx.texts.spools.saved(head, spoolLabel(spool));
    return { state: 'done', text, outcome, ...undo };
  },

  async undo(stored, ctx): Promise<RunResult> {
    const outcome = stored as SpoolOutcome;
    const { printerId, tool, head, before, after } = outcome;
    const failed = (text: string): RunResult => ({ state: 'failed', text, outcome });
    const printer = (await ctx.book.printers()).find(({ id }) => id === printerId);
    if (before === null || printer === undefined || loadedOn(printer, tool)?.id !== after) {
      return failed(ctx.texts.spools.changedSince(head));
    }
    const { status, body } = await ctx.act({
      method: 'PUT',
      url: `/api/printers/${printerId}/filament`,
      body: { spoolId: before.id, ...(tool === null ? {} : { tool }) },
    });
    if (status !== 200) return failed(refusedAs(head, body, ctx));
    return { state: 'done', text: ctx.texts.spools.saved(head, before.label), outcome };
  },
};
