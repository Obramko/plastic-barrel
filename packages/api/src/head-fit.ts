import {
  type ColourRule,
  type FilamentProfile,
  headsForSlots,
  type LotFilament,
  orderAccepts,
  type PlateRole,
  type QueueRow,
  runoutPeriod,
  type SchedulerPrinter,
  type Span,
  type toolsOfSlots,
  type UntrackedEntry,
} from '@plastic-barrel/core';

/** A filament profile as the list of a printer without tracking reads it. */
export type ListProfile = Pick<FilamentProfile, 'id' | 'name' | 'filamentIds'>;

/** The filament of a printer or of one of its tools, tracked or not. */
export type HeadFilament = Pick<SchedulerPrinter, 'spool' | 'untracked'> & { empty?: boolean };

/** What a plate asks of the filament of a printer. */
export interface PlateFilament {
  /** Which slots use filament and how each is fed. */
  slots: Parameters<typeof toolsOfSlots>[0];
  /** Which slot prints which colour of each part. */
  roles: readonly PlateRole[];
  /** The filament of the whole plate. */
  grams: number;
}

/** What a head's filament is judged with. */
export interface HeadContext {
  profiles: readonly ListProfile[];
  /** The farm's named colour of a Spoolman filament. */
  namedOf: (filamentId: string) => string | null;
  /** The colours and filaments the rules of an order's row are read against. */
  world: (orderId: string | null) => Parameters<typeof orderAccepts>[3];
}

/**
 * The filaments each entry of a printer's list without tracking may be (untracked filament design
 * 8.1, 8.2): the Spoolman filaments linked to its profile, only those of the colours ticked when
 * some are; an entry with none left is an unknown filament. One lot per filament, so a row fits when
 * any one of them passes it.
 */
export function untrackedLots(
  entries: readonly UntrackedEntry[],
  profiles: readonly ListProfile[],
  namedOf: (filamentId: string) => string | null,
): LotFilament[] {
  return entries.flatMap((entry): LotFilament[] => {
    const linked = profiles.find((profile) => profile.id === entry.filamentProfileId)?.filamentIds;
    const ticked = new Set(entry.namedColourIds);
    const ids = (linked ?? []).filter((id) => {
      if (ticked.size === 0) return true;
      const colour = namedOf(id);
      return colour !== null && ticked.has(colour);
    });
    return ids.length === 0
      ? [{ kind: 'unknown' }]
      : ids.map((id) => ({ kind: 'filaments', filamentIds: [id] }));
  });
}

/**
 * Whether a row's colour rules take what a printer holds (spec 6.5): any one of `lots`, each tested
 * as a loaded spool's filament is; null, a spool the farm does not know, takes every row.
 */
export function takesRules(
  lots: readonly LotFilament[] | null,
  rules: Record<string, ColourRule[]>,
  world: Parameters<typeof orderAccepts>[3],
  namedOf: (filamentId: string) => string | null,
): boolean {
  if (lots === null) return true;
  return lots.some((loaded) =>
    Object.entries(rules).every(([partId, partRules]) => {
      const asked = Object.fromEntries(partRules.map((rule) => [rule.roleId, loaded]));
      return orderAccepts(
        { parts: [{ partId, margin: null, rules: partRules }] },
        partId,
        asked,
        world,
        namedOf,
      );
    }),
  );
}

/**
 * The rules one head of a printer answers for (untracked filament per head design 10.2): every rule
 * when it prints the whole plate, else those of the roles its slots print.
 */
export function rulesOfHead(
  rules: Record<string, ColourRule[]>,
  roles: readonly PlateRole[],
  slots: readonly number[],
  whole: boolean,
): Record<string, ColourRule[]> {
  if (whole) return rules;
  return Object.fromEntries(
    Object.entries(rules).flatMap(([partId, partRules]) => {
      const own = partRules.filter((rule) =>
        roles.some(
          (role) =>
            role.partId === partId && role.roleId === rule.roleId && slots.includes(role.slot),
        ),
      );
      return own.length === 0 ? [] : [[partId, own]];
    }),
  );
}

/**
 * Whether what a head holds suits the rules it answers for. This is the one place that judges a
 * head's filament for a plate, of a printer with one head as of one with several.
 */
export function headTakes(
  holds: HeadFilament,
  rules: Record<string, ColourRule[]>,
  orderId: string | null,
  context: HeadContext,
): boolean {
  if (holds.empty === true) return false;
  const filamentId = holds.spool?.filamentId ?? null;
  const lots: LotFilament[] | null =
    holds.untracked != null
      ? untrackedLots(holds.untracked, context.profiles, context.namedOf)
      : filamentId === null
        ? null
        : [{ kind: 'filaments', filamentIds: [filamentId] }];
  return takesRules(lots, rules, context.world(orderId), context.namedOf);
}

/**
 * The tools whose filament does not suit a row's plate (untracked filament per head design 10.2);
 * none when the printer takes it. A printer without tool macros is tool 0.
 */
export function misfitTools(
  printer: HeadFilament & Pick<SchedulerPrinter, 'tools'>,
  plate: Pick<PlateFilament, 'slots' | 'roles'>,
  row: Pick<QueueRow, 'rules' | 'orderId'>,
  context: HeadContext,
): number[] {
  const heads = headsForSlots(printer, plate.slots);
  return heads.flatMap(({ tool, holds, slots }) => {
    const numbers = slots.map(({ slot }) => slot);
    const rules = rulesOfHead(row.rules, plate.roles, numbers, heads.length === 1);
    return headTakes(holds, rules, row.orderId, context) ? [] : [tool ?? 0];
  });
}

/**
 * When the tracked spools of a plate may run out in a print from `printAt` to `endsAt` (untracked
 * filament per head design 10.5): a period per head whose spool is short, the first to begin first.
 */
export function headRunouts(
  printer: HeadFilament & Pick<SchedulerPrinter, 'tools'>,
  plate: Pick<PlateFilament, 'slots' | 'grams'>,
  fullSpoolG: number,
  printAt: Date,
  endsAt: Date,
): Span[] {
  const heads = headsForSlots(printer, plate.slots);
  return heads
    .flatMap(({ holds, slots }) => {
      const period = runoutPeriod({
        printAt,
        endsAt,
        plateG:
          heads.length === 1 ? plate.grams : slots.reduce((grams, slot) => grams + slot.grams, 0),
        remainingG: holds.spool?.remainingG ?? null,
        wholeG: holds.spool?.initialG ?? fullSpoolG,
      });
      return period === null ? [] : [period];
    })
    .sort((a, b) => a.from.getTime() - b.from.getTime());
}
