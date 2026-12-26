import type { Named } from '@plastic-barrel/core';
import type { BookFilament, BookLoaded, BookPrinter } from './book.ts';
import { answers, type Picked, pick } from './choose.ts';
import type { Button, CommandContext, Resolution } from './model.ts';

/** Where a job on filament is done; `tool` is a head from 0, null while none is named. */
export interface HeadInput {
  printer: Picked;
  tool: number | null;
}

const NOBODY: Named = { words: '', names: [] };

export async function pickPrinter(named: Named | null, ctx: CommandContext): Promise<Picked> {
  const printers = await ctx.book.printers();
  return pick(
    named ?? NOBODY,
    printers,
    ({ name }) => name,
    () => true,
  );
}

/** The printer that was found; null while it is asked for. */
export async function printerOf(
  { printer }: HeadInput,
  ctx: CommandContext,
): Promise<BookPrinter | null> {
  if (!('id' in printer)) return null;
  return (await ctx.book.printers()).find(({ id }) => id === printer.id) ?? null;
}

/** What a head or a printer without heads of its own holds. */
export function loadedOn(printer: BookPrinter, tool: number | null): BookLoaded | null {
  if (tool === null) return printer.spool;
  return printer.tools?.find((one) => one.tool === tool)?.spool ?? null;
}

/** What a head holds in words; a head that is not the active one knows its filament by id only. */
export function loadedLabel(
  loaded: BookLoaded | null,
  filaments: readonly BookFilament[],
): string | null {
  if (loaded === null) return null;
  const known = filaments.find(({ id }) => id === loaded.filamentId)?.name;
  const name = loaded.filamentName ?? known ?? loaded.material;
  return loaded.id === null ? name : spoolName(loaded.id, name);
}

export const spoolName = (id: string, name: string) =>
  [`№${id}`, name].filter((one) => one !== '').join(' ');

/** Asks which printer is meant. */
export async function askPrinter(input: HeadInput, ctx: CommandContext): Promise<Resolution> {
  const { rows, whichPrinter, noPrinter, somethingElse } = ctx.texts;
  const { words, known, options } =
    'id' in input.printer ? { words: '', known: false, options: [] } : input.printer;
  const text = words === '' ? rows.whichPrinter : (known ? whichPrinter : noPrinter)(words);
  const printers = await ctx.book.printers();
  const choices = options.flatMap((id): Button[] => {
    const found = printers.find((printer) => printer.id === id);
    if (found === undefined) return [];
    return [{ label: found.name, do: { do: 'set', patch: { printer: { id } } } }];
  });
  return {
    kind: 'ask',
    text,
    rows: answers(ctx, choices, { what: 'name', label: somethingElse, text }),
  };
}

/** Asks which head is meant; `holds` says what each has, for its button. */
export function askHead(
  input: HeadInput,
  printer: string,
  heads: readonly number[],
  holds: (tool: number) => string | null,
  ctx: CommandContext,
): Resolution {
  const { whichHead, noHead } = ctx.texts;
  const which = whichHead(printer);
  const choices = heads.map((tool): Button => {
    const has = holds(tool);
    return {
      label: has === null ? `T${tool}` : `T${tool}: ${has}`,
      do: { do: 'set', patch: { tool } },
    };
  });
  return {
    kind: 'ask',
    text: input.tool === null ? which : `${noHead(printer, input.tool)} ${which}`,
    rows: answers(ctx, choices, null),
  };
}

/** A typed head, "1" or "T1"; null for anything else. */
export function typedHead(answer: number | Named): number | null {
  if (typeof answer === 'number') return answer;
  const digits = /^[tт]\s*(\d{1,2})$/iu.exec(answer.words.trim())?.[1];
  return digits === undefined ? null : Number(digits);
}
