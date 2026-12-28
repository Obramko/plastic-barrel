import type { UntrackedFilament } from './farm.ts';
import type { PrinterView } from './hooks.ts';
import {
  type EmptyBy,
  type PrinterSnapshot,
  sensorHead,
  sensorReading,
  sensorsOf,
} from './printer.ts';
import type { SlotFeed } from './printing/gcode-read.ts';
import type { UntrackedEntry } from './spool-history.ts';

/**
 * What the farm keeps of one tool of a printer with tool macros (untracked filament per head
 * design 8.1): the spool on it, or what a person said when the spool was taken off.
 */
export interface StoredTool {
  /** The tool, from 0. */
  tool: number;
  /**
   * The Spoolman spool on it: the one its macro names, or one made active at the printer without
   * naming a tool; null for none.
   */
  spoolId: string | null;
  /**
   * The spool the printer last named for it, in its macro or saved variable; null for none. While it
   * says the same again it is no news, so it does not put an older spool back.
   */
  reported: string | null;
  /** Filament without tracking on the tool; null for none. */
  untracked: UntrackedFilament | null;
  /** The list `untracked` held last, offered again next time; null before the first. */
  untrackedLast: UntrackedEntry[] | null;
  /**
   * Since when the tool is empty and how it became so; null when it is not. `sensorSeenEmpty` as in
   * `PrinterRuntime.emptied`, of the tool's own sensor; missing reads as false.
   */
  empty: { since: Date; by: EmptyBy; sensorSeenEmpty?: boolean } | null;
}

/** Whether a person said what the tool holds, so no spool counts for it. */
export function isMarked(tool: Pick<StoredTool, 'untracked' | 'empty'>): boolean {
  return tool.untracked !== null || tool.empty !== null;
}

/**
 * The tools after the printer reported the spool of each: a spool on a tool ends what a person said
 * about it (design 2.5), none keeps it. A tool the report leaves out is gone. What the printer named
 * before is no news, so a spool made active without naming a tool stays on its tool. It stays too when
 * the printer forgets the older one while `active`, its active spool, is still that spool.
 */
export function toolsAfterReport(
  before: readonly StoredTool[],
  spools: Record<number, string | null>,
  active: string | null,
): StoredTool[] {
  const named = new Set<string>();
  const after = Object.entries(spools).map(([number, reported]): StoredTool => {
    const tool = Number(number);
    const known = before.find((candidate) => candidate.tool === tool);
    if (known?.reported === reported) return known;
    const kept = known ?? { untracked: null, untrackedLast: null, empty: null };
    if (reported !== null) {
      named.add(reported);
      return { ...kept, tool, spoolId: reported, reported, untracked: null, empty: null };
    }
    const own = known !== undefined && known.spoolId !== known.reported ? known.spoolId : null;
    return { ...kept, tool, spoolId: own === active ? own : null, reported };
  });
  // A spool the printer now names for one tool is no longer on the tool it was only active on.
  return after.map((tool) =>
    tool.spoolId !== null && tool.spoolId !== tool.reported && named.has(tool.spoolId)
      ? { ...tool, spoolId: tool.reported }
      : tool,
  );
}

/**
 * The tools after the printer's active spool changed from `before` to `now` while `tool` was the
 * active tool (design 2.5). A spool no tool has is on the active tool, and ends what a person said
 * about it. The spool the printer names for a tool is a tool change that made it active, unless the
 * tool's own spool was active until now: then a person chose the older one again. Clearing the active
 * spool takes it off a tool only when the printer names none for that tool: a tool change clears it
 * too.
 */
export function toolsAfterActive(
  tools: StoredTool[],
  { before, now, tool }: { before: string | null; now: string | null; tool: number },
): StoredTool[] {
  if (now === before) return tools;
  if (now === null) {
    return tools.map((known) =>
      known.spoolId === before && known.reported === null ? { ...known, spoolId: null } : known,
    );
  }
  if (tools.some(({ spoolId }) => spoolId === now)) return tools;
  const named = tools.find(({ reported }) => reported === now);
  if (named !== undefined) {
    const fromOther = tools.some(
      (other) => other.tool !== tool && before !== null && other.spoolId === before,
    );
    if (named.tool !== tool || fromOther) return tools;
  }
  return withTool(tools, tool, { spoolId: now, untracked: null, empty: null });
}

/** The tools with one of them changed. */
export function withTool(
  tools: readonly StoredTool[],
  tool: number,
  change: Partial<StoredTool>,
): StoredTool[] {
  return tools.map((known) => (known.tool === tool ? { ...known, ...change } : known));
}

/**
 * The tools after a snapshot: a tool's empty mark ends once its own sensor read none and then
 * filament (untracked filament per head design 11.2). The same tools when nothing changed.
 */
export function foldToolMarks(
  tools: StoredTool[],
  snapshot: Pick<PrinterSnapshot, 'filamentSensors'>,
  sensorTools: Record<string, number>,
): StoredTool[] {
  let changed = tools;
  for (const { tool, empty } of tools) {
    if (empty === null) continue;
    const reading = ownReading({ snapshot, tools, sensorTools }, tool);
    if (reading === 'none' && empty.sensorSeenEmpty !== true) {
      changed = withTool(changed, tool, { empty: { ...empty, sensorSeenEmpty: true } });
    } else if (reading === 'loaded' && empty.sensorSeenEmpty === true) {
      changed = withTool(changed, tool, { empty: null });
    }
  }
  return changed;
}

/** What the sensors that watch one head alone read. */
function ownReading(printer: Parameters<typeof sensorsOf>[0], tool: number) {
  const own = printer.snapshot.filamentSensors.filter(
    ({ name }) => sensorHead(printer, name) === tool,
  );
  return sensorReading(own);
}

/**
 * Whether one head needs filament before it prints: a person said it is empty or its spool went
 * elsewhere, its own sensor reads none, or its filament ran out (untracked filament per head design
 * 11.2). What stops the whole printer is left out: see `startHurdles`.
 */
export function headNeedsFilament(view: PrinterView, tool: number): boolean {
  if (loadedOn(view, tool).empty !== null) return true;
  if (view.filamentOut === true && view.filamentOutTool === tool) return true;
  return speaksPerHead(view) && ownReading(view, tool) === 'none';
}

/** Whether a sensor or a runout is about one head of the printer. */
function speaksPerHead(view: PrinterView): boolean {
  if ((view.tools ?? []).length === 0) return false;
  return Object.keys(view.sensorTools ?? {}).length > 0 || (view.filamentOutTool ?? null) !== null;
}

/** The printer with only the sensors and the runout that are about these heads or about all of it. */
function sensedBy(view: PrinterView, tools: readonly number[]): PrinterView {
  if (!speaksPerHead(view)) return view;
  const out = view.filamentOutTool ?? null;
  return {
    ...view,
    snapshot: { ...view.snapshot, filamentSensors: sensorsOf(view, tools) },
    sensorTools: {},
    filamentOut: view.filamentOut === true && (out === null || tools.includes(out)),
    filamentOutTool: null,
  };
}

/**
 * The printer as each of its heads sees it, while a sensor or a runout is about one of them; null
 * when all it says is about the whole printer (untracked filament per head design 11.2).
 */
export function viewsPerHead(view: PrinterView): PrinterView[] | null {
  if (!speaksPerHead(view)) return null;
  return (view.tools ?? []).map(({ tool }) => viewOnTool(view, tool));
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
 * The printer as one of its tools sees it: `spool`, `untracked` and `empty` are the tool's, and the
 * filament sensors and a runout of the other tools are left out.
 */
export function viewOnTool(view: PrinterView, tool: number): PrinterView {
  if ((view.tools ?? []).length === 0) return view;
  return { ...sensedBy(view, [tool]), ...loadedOn(view, tool) };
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
  return { ...sensedBy(view, tools), untracked: null, empty: empty ?? null };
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
