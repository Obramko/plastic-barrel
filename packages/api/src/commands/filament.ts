import type { Draft } from '@plastic-barrel/core';
import type { BookControl, BookFilament, BookPrinter } from './book.ts';
import { answers, yesOrNo } from './choose.ts';
import {
  askHead,
  askPrinter,
  type HeadInput,
  loadedLabel,
  loadedOn,
  pickPrinter,
  printerOf,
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

type FilamentAction = 'load_filament' | 'unload_filament';
type FilamentDraft = Extract<Draft, { action: FilamentAction }>;

interface FilamentInput extends HeadInput {
  /** The temperature the person chose; null for that of the last print. */
  tempC: number | null;
}

interface FilamentOutcome {
  printerId: string;
  head: string;
  at: string;
}

/** The nozzle temperatures the app takes for this, and the ones offered when no print tells one. */
const TEMP_MIN = 150;
const TEMP_MAX = 350;
const USUAL_TEMPS = [200, 220, 240, 260];

/** How long the chat waits for the printer; after that the end comes from the printer's log. */
const SOON_MS = 2_000;

const LOGGED: Record<FilamentAction, string> = {
  load_filament: 'filament_loaded',
  unload_filament: 'filament_unloaded',
};

/** The head it is done on: null on a printer with one, undefined while it is unclear. */
function headOf({ tools }: BookControl, asked: number | null): number | null | undefined {
  if (tools <= 1) return asked === null || asked === 0 ? null : undefined;
  return asked !== null && asked < tools ? asked : undefined;
}

/** Why the printer does not do it now, or asks which head is meant; null when it can. */
function inTheWay(
  action: FilamentAction,
  input: FilamentInput,
  printer: BookPrinter,
  control: BookControl,
  filaments: readonly BookFilament[],
  ctx: CommandContext,
): Resolution | null {
  const { texts } = ctx;
  const refuse = (text: string, passing = false): Resolution => ({ kind: 'refuse', text, passing });
  const code = printer.filamentChange == null ? control.actions[action] : 'filament_change_open';
  if (code != null) return refuse(texts.prints.refusedAs(printer.name, code, code), true);
  const binding = control.bindings[action];
  if (binding == null || !binding.present) return refuse(texts.filament.noMacro(printer.name));
  const active = printer.snapshot.activeTool ?? 0;
  if (binding.toolParam === null && control.tools > 1 && input.tool !== active) {
    if (input.tool !== null) return refuse(texts.filament.onlyActive(printer.name, active));
  } else if (headOf(control, input.tool) === undefined) {
    if (control.tools <= 1) return refuse(texts.noHead(printer.name, input.tool ?? 0));
    const holds = (tool: number) => loadedLabel(loadedOn(printer, tool), filaments);
    return askHead(input, printer.name, [...Array(control.tools).keys()], holds, ctx);
  }
  return null;
}

/** The printer with the head and the temperature; null when a question or a refusal comes first. */
async function settled(action: FilamentAction, input: FilamentInput, ctx: CommandContext) {
  const printer = await printerOf(input, ctx);
  if (printer === null) return { found: await askPrinter(input, ctx) };
  const [control, { filaments }] = await Promise.all([
    ctx.book.control(printer.id),
    ctx.book.filaments(),
  ]);
  const found = inTheWay(action, input, printer, control, filaments, ctx);
  if (found !== null) return { found };
  const active = printer.snapshot.activeTool ?? 0;
  const tool = control.tools <= 1 ? null : (input.tool ?? active);
  const lastC = control.spoolTempsC[String(tool ?? active)] ?? null;
  const tempC = input.tempC ?? (lastC === null ? null : Math.round(lastC));
  return { printer, tool, tempC, head: ctx.texts.head(printer.name, tool) };
}

/** Loads or unloads filament with the printer's own macro, after its nozzle is hot. */
function filamentJob(action: FilamentAction): ActionHandler<FilamentDraft, FilamentInput> {
  const loads = action === 'load_filament';
  const doneText = (head: string, { texts }: CommandContext) =>
    [
      loads ? texts.filament.loaded(head) : texts.filament.unloaded(head),
      texts.filament.stillHot,
    ].join('\n');

  return {
    async start({ printer, tool }, ctx) {
      return { printer: await pickPrinter(printer, ctx), tool, tempC: null };
    },

    async typed(input, answer, ctx) {
      const printer = await printerOf(input, ctx);
      if (printer === null) {
        if (typeof answer === 'number') return null;
        return { ...input, printer: await pickPrinter(answer, ctx) };
      }
      const [control, { filaments }] = await Promise.all([
        ctx.book.control(printer.id),
        ctx.book.filaments(),
      ]);
      const found = inTheWay(action, input, printer, control, filaments, ctx);
      if (found?.kind === 'ask') {
        const tool = typedHead(answer);
        return tool === null || headOf(control, tool) === undefined ? null : { ...input, tool };
      }
      if (typeof answer !== 'number' || answer < TEMP_MIN || answer > TEMP_MAX) return null;
      return { ...input, tempC: answer };
    },

    async resolve(input, ctx): Promise<Resolution> {
      const { filament } = ctx.texts;
      const refused = lacks(ctx, 'printers.maintain');
      if (refused !== null) return refused;
      const look = await settled(action, input, ctx);
      if ('found' in look) return look.found;
      const { printer, tool, tempC, head } = look;
      const question = filament.howHot(head);
      const typing = { what: 'number' as const, label: filament.anotherTemp, text: question };
      if (tempC === null) {
        const usual = USUAL_TEMPS.map(
          (temp): Button => ({
            label: filament.degrees(temp),
            do: { do: 'set', patch: { tempC: temp } },
          }),
        );
        const text = `${filament.noLastPrint} ${question}`;
        return { kind: 'ask', text, rows: answers(ctx, usual, typing) };
      }
      const { label, ...type } = { ...typing, do: 'type' as const };
      return {
        kind: 'card',
        text: [
          loads ? filament.loadCard(head, tempC) : filament.unloadCard(head, tempC),
          ...(input.tempC === null ? [filament.asLastPrint] : []),
          ...(loads ? [filament.putInFirst] : []),
          ...(printer.mode === 'auto' ? [filament.goesManual] : []),
        ].join('\n'),
        same: JSON.stringify([printer.id, tool, tempC, printer.snapshot.job.state === 'paused']),
        rows: [...yesOrNo(ctx, loads ? filament.load : filament.unload), [{ label, do: type }]],
      };
    },

    async run(input, _how, ctx): Promise<RunResult> {
      const { texts } = ctx;
      const look = await settled(action, input, ctx);
      if ('found' in look || look.tempC === null) {
        return { state: 'failed', text: texts.movedOn, outcome: null };
      }
      const { printer, tool, tempC, head } = look;
      const outcome: FilamentOutcome = { printerId: printer.id, head, at: ctx.now.toISOString() };
      // The route answers when the printer is done, which takes minutes. A failure after that is in
      // the printer's log, where `settle` reads it.
      const acting = ctx
        .act({
          method: 'POST',
          url: `/api/printers/${printer.id}/maintenance/${action}`,
          body: { tempC, ...(tool === null ? {} : { tool }) },
        })
        .catch(() => ({ status: 500, body: null }));
      const answer = await Promise.race([acting, soon()]);
      if (answer === null) {
        const { loading, unloading } = texts.filament;
        return { state: 'waiting', text: (loads ? loading : unloading)(head, tempC), outcome };
      }
      if (answer.status === 204) return { state: 'done', text: doneText(head, ctx), outcome };
      const { code = '', error = '' } = (answer.body ?? {}) as { code?: string; error?: string };
      const text =
        answer.status === 500 ? texts.brokeOff : texts.prints.refusedAs(head, code, error);
      return { state: 'failed', text, outcome };
    },

    async settle(stored, ctx): Promise<RunResult | null> {
      const outcome = stored as FilamentOutcome;
      const { printerId, head, at } = outcome;
      const entry = (await ctx.book.log(printerId)).find(
        ({ condition, raisedAt }) => condition === LOGGED[action] && raisedAt >= at,
      );
      if (entry === undefined) return null;
      return entry.failed
        ? { state: 'failed', text: ctx.texts.prints.failed(head, entry.message ?? ''), outcome }
        : { state: 'done', text: doneText(head, ctx), outcome };
    },
  };
}

function soon(): Promise<null> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(null), SOON_MS).unref();
  });
}

export const loadFilament = filamentJob('load_filament');
export const unloadFilament = filamentJob('unload_filament');
