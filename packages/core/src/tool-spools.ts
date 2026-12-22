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
