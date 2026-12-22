import type { UntrackedFilament } from './farm.ts';
import type { PrinterView } from './hooks.ts';
import type { EmptyBy } from './printer.ts';
import type { SlotFeed } from './printing/gcode-read.ts';
import type { UntrackedEntry } from './spool-history.ts';

/**
 * What the farm keeps of one tool of a printer with tool macros (untracked filament per head
 * design 8.1): the spool the printer last reported for it, or what a person said when the spool was
 * taken off.
 */
export interface StoredTool {
  /** The tool, from 0. */
  tool: number;
  /** The Spoolman spool its macro names; null for none. */
  spoolId: string | null;
  /** Filament without tracking on the tool; null for none. */
  untracked: UntrackedFilament | null;
  /** The list `untracked` held last, offered again next time; null before the first. */
  untrackedLast: UntrackedEntry[] | null;
  /** Since when the tool is empty and how it became so; null when it is not. */
  empty: { since: Date; by: EmptyBy } | null;
}

/** Whether a person said what the tool holds, so no spool counts for it. */
export function isMarked(tool: Pick<StoredTool, 'untracked' | 'empty'>): boolean {
  return tool.untracked !== null || tool.empty !== null;
}

/**
 * The tools after the printer reported the spool of each: a spool on a tool ends what a person said
 * about it (design 2.5), none keeps it. A tool the report leaves out is gone.
 */
export function toolsAfterReport(
  before: readonly StoredTool[],
  spools: Record<number, string | null>,
): StoredTool[] {
  return Object.entries(spools).map(([number, spoolId]) => {
    const tool = Number(number);
    const known = before.find((candidate) => candidate.tool === tool);
    const kept = known ?? { untracked: null, untrackedLast: null, empty: null };
    return spoolId === null
      ? { ...kept, tool, spoolId }
      : { ...kept, tool, spoolId, untracked: null, empty: null };
  });
}

/** The tools with one of them changed. */
export function withTool(
  tools: readonly StoredTool[],
  tool: number,
  change: Partial<StoredTool>,
): StoredTool[] {
  return tools.map((known) => (known.tool === tool ? { ...known, ...change } : known));
}

/** What a printer holds for one tool, or, on a printer without tool macros, for every tool. */
export type LoadedOnTool = Required<Pick<PrinterView, 'spool' | 'untracked' | 'empty'>>;

/** What a tool of a printer holds: its own on a printer with tool macros, else the printer's. */
export function loadedOn(
  view: Pick<PrinterView, 'spool' | 'untracked' | 'empty' | 'tools'>,
  tool: number,
): LoadedOnTool {
  const known = view.tools?.find((candidate) => candidate.tool === tool);
  const from = known ?? view;
  return { spool: from.spool, untracked: from.untracked ?? null, empty: from.empty ?? null };
}

/** The printer as one of its tools sees it: `spool`, `untracked` and `empty` are the tool's. */
export function viewOnTool(view: PrinterView, tool: number): PrinterView {
  return (view.tools ?? []).length === 0 ? view : { ...view, ...loadedOn(view, tool) };
}

/** The printer as the tool printing now sees it, tool 0 when none is known. */
export function viewOnActiveTool(view: PrinterView): PrinterView {
  if ((view.tools ?? []).length === 0) return view;
  return viewOnTool(view, view.snapshot.activeTool ?? 0);
}

/**
 * The printer as a file with these slots sees it (untracked filament per head design 4): with the
 * filament of the tool that prints it, or, for one several tools print, empty when one of them is.
 * `filled` names the tools a person is about to put a spool on, which count as holding one.
 */
export function viewForSlots(
  view: PrinterView,
  slots: ReadonlyArray<{ slot: number; grams: number; feed?: SlotFeed }>,
  filled: readonly number[] = [],
): PrinterView {
  if ((view.tools ?? []).length === 0 || slots.length === 0) return view;
  const tools = [...new Set(toolsOfSlots(slots).map(({ tool }) => tool))];
  const [only = 0] = tools;
  if (tools.length <= 1) {
    const seen = viewOnTool(view, only);
    return filled.includes(only) ? { ...seen, untracked: null, empty: null } : seen;
  }
  const empty = tools
    .filter((tool) => !filled.includes(tool))
    .map((tool) => loadedOn(view, tool).empty)
    .find((mark) => mark !== null);
  return { ...view, untracked: null, empty: empty ?? null };
}

/**
 * The tools a file prints with and the slot each prints (untracked filament per head design 4): a
 * slot with a tool of its own prints with the tool of its number, any other with tool 0. In copy
 * and mirror mode tools 0 and 1 print the same slot. Slots the file uses no filament of are left
 * out, unless it states none for any.
 */
export function toolsOfSlots<S extends { slot: number; grams: number; feed?: SlotFeed }>(
  slots: readonly S[],
  mode: 'copy' | 'mirror' | null = null,
): Array<{ tool: number; slot: S }> {
  const used = slots.filter((slot) => slot.grams > 0);
  const printed = used.length > 0 ? used : slots;
  if (mode !== null)
    return printed.slice(0, 1).flatMap((slot) => [0, 1].map((tool) => ({ tool, slot })));
  return printed.map((slot) => ({ tool: slot.feed === 'tool' ? slot.slot : 0, slot }));
}

/**
 * One head of a printer in a print and the slots it prints. `tool` is null on a printer without
 * tool macros, whose one filament feeds every slot.
 */
export interface HeadUse<H, S> {
  tool: number | null;
  /** The head's own filament, or the printer's when it has no heads or does not list this one. */
  holds: H;
  slots: S[];
}

/** The heads that print a file with these slots, by tool (untracked filament per head design 10.1). */
export function headsForSlots<
  P extends { tools?: ReadonlyArray<{ tool: number }> },
  S extends { slot: number; grams: number; feed?: SlotFeed },
>(printer: P, slots: readonly S[]): Array<HeadUse<P | NonNullable<P['tools']>[number], S>> {
  const heads: ReadonlyArray<NonNullable<P['tools']>[number]> = printer.tools ?? [];
  if (heads.length === 0 || slots.length === 0) {
    return [{ tool: null, holds: printer, slots: [...slots] }];
  }
  const used = toolsOfSlots(slots);
  return [...new Set(used.map(({ tool }) => tool))]
    .sort((a, b) => a - b)
    .map((tool) => ({
      tool,
      holds: heads.find((head) => head.tool === tool) ?? printer,
      slots: used.filter((one) => one.tool === tool).map(({ slot }) => slot),
    }));
}
