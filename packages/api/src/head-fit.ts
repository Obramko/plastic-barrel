import {
  type ColourRule,
  type ConfirmReason,
  type DensityOf,
  type FilamentFit,
  type FilamentProfile,
  filamentFit,
  type HeldFilament,
  headsForSlots,
  type LotFilament,
  neededG,
  orderAccepts,
  type PlateRole,
  type PlateSlot,
  type QueueRow,
  runoutPeriod,
  type SchedulerPrinter,
  type SlotProfile,
  type Span,
  toolsOfSlots,
  type UntrackedEntry,
} from '@plastic-barrel/core';

/** A filament profile as the list of a printer without tracking reads it. */
export type ListProfile = Pick<FilamentProfile, 'id' | 'name' | 'material' | 'filamentIds'>;

/** The filament of a printer or of one of its tools, tracked or not. */
export type HeadFilament = Pick<SchedulerPrinter, 'spool' | 'untracked'> & { empty?: boolean };

/** What a plate asks of the filament of a printer. */
export interface PlateFilament {
  /** Which slots use filament, how each is fed and what its filament profile asks for. */
  slots: ReadonlyArray<
    Parameters<typeof toolsOfSlots>[0][number] & SlotProfile & Pick<PlateSlot, 'slicerDensity'>
  >;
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
  /** The material of a Spoolman filament; null when the farm does not know it. */
  materialOf: (filamentId: string) => string | null;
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

/** How a head's filament suits a plate of a row: `colour` when the row's colour rules refuse it. */
export type HeadFit = FilamentFit | 'colour';

const BEST_FIRST: readonly HeadFit[] = ['fits', 'confirm', 'other_material', 'colour'];

/**
 * How what a head holds suits the rules it answers for and the filament profile of the slot it
 * begins with (scheduler rethink spec 6.5a), null for a slot the printer does not feed by itself.
 * Both are judged on the same filament: of a list without tracking the best entry counts, among
 * those the rules take. This is the one place that judges a head's filament for a plate, of a
 * printer with one head as of one with several.
 */
export function headFit(
  holds: HeadFilament,
  rules: Record<string, ColourRule[]>,
  begins: SlotProfile | null,
  orderId: string | null,
  context: HeadContext,
): HeadFit {
  if (holds.empty === true) return 'colour';
  const takes = (lots: LotFilament[] | null) =>
    takesRules(lots, rules, context.world(orderId), context.namedOf);
  const judge = (held: HeldFilament) =>
    begins === null ? 'fits' : filamentFit(begins, held, context.materialOf);
  if (holds.untracked != null) {
    const fits = holds.untracked.flatMap((entry) => {
      const profile = context.profiles.find((one) => one.id === entry.filamentProfileId);
      return untrackedLots([entry], context.profiles, context.namedOf)
        .filter((lot) => takes([lot]))
        .map((lot) =>
          judge({
            profileId: entry.filamentProfileId,
            filamentIds: lot.kind === 'filaments' ? lot.filamentIds : [],
            materials: profile === undefined ? [] : [profile.material],
          }),
        );
    });
    return BEST_FIRST.find((fit) => fits.some((one) => one === fit)) ?? 'colour';
  }
  const spool = holds.spool;
  const filamentId = spool?.filamentId ?? null;
  // A spool the farm does not know, or one typed in by hand, is not compared with anything.
  if (spool == null || filamentId === null) return 'fits';
  if (!takes([{ kind: 'filaments', filamentIds: [filamentId] }])) return 'colour';
  return judge({ profileId: null, filamentIds: [filamentId], materials: [spool.material] });
}

/** A printer as the check of its heads reads it. */
export type HeadsPrinter = HeadFilament & Pick<SchedulerPrinter, 'tools'>;

type PlateSlots = Pick<PlateFilament, 'slots' | 'roles'>;

/** Every head that prints a row's plate, with the slot it begins with and how its filament suits. */
export function headFits(
  printer: HeadsPrinter,
  plate: PlateSlots,
  row: Pick<QueueRow, 'rules' | 'orderId'>,
  context: HeadContext,
) {
  const heads = headsForSlots(printer, plate.slots);
  return heads.map(({ tool, holds, slots }) => {
    const used = toolsOfSlots(slots).map(({ slot }) => slot);
    const [first] = used;
    // A slot changed at a pause waits for a person anyway, and its filament is not on yet.
    const begins = first === undefined || first.feed === 'pause' ? null : first;
    const numbers = slots.map(({ slot }) => slot);
    const rules = rulesOfHead(row.rules, plate.roles, numbers, heads.length === 1);
    return {
      tool,
      holds,
      used,
      begins,
      fit: headFit(holds, rules, begins, row.orderId, context),
    };
  });
}

/**
 * The tools whose filament does not suit a row's plate (untracked filament per head design 10.2),
 * by its colour rules or by the material; none when the printer takes it. A printer without tool
 * macros is tool 0.
 */
export function misfitTools(
  printer: HeadsPrinter,
  plate: PlateSlots,
  row: Pick<QueueRow, 'rules' | 'orderId'>,
  context: HeadContext,
): number[] {
  return headFits(printer, plate, row, context).flatMap(({ tool, fit }) =>
    fit === 'colour' || fit === 'other_material' ? [tool ?? 0] : [],
  );
}

/**
 * An answer about a row and one of its plates, each worked out once: a forecast asks about the same
 * rows and plates at every step. Kept by the rules themselves, which a forecast's copies of a row
 * share, so a row whose rules changed is judged anew. For one snapshot, whose filaments do not change.
 */
export function rememberedPerPlate<T>(
  answer: (row: Pick<QueueRow, 'rules' | 'orderId'>, plateId: string) => T,
): (row: Pick<QueueRow, 'rules' | 'orderId'>, plateId: string) => T {
  const known = new WeakMap<object, Map<string, { value: T }>>();
  return (row, plateId) => {
    let answers = known.get(row.rules);
    if (answers === undefined) {
      answers = new Map();
      known.set(row.rules, answers);
    }
    const key = `${row.orderId ?? ''}|${plateId}`;
    let found = answers.get(key);
    if (found === undefined) {
      found = { value: answer(row, plateId) };
      answers.set(key, found);
    }
    return found.value;
  };
}

/** `misfitTools` of one printer, each answer worked out once (`rememberedPerPlate`). */
export function rememberedMisfits(
  printer: HeadsPrinter,
  useOf: (plateId: string) => PlateSlots,
  context: HeadContext,
): (row: Pick<QueueRow, 'rules' | 'orderId'>, plateId: string) => number[] {
  return rememberedPerPlate((row, plateId) => misfitTools(printer, useOf(plateId), row, context));
}

/** Whether every head's filament takes the row's colour rules, whatever its material. */
export function meetsRules(
  printer: HeadsPrinter,
  plate: PlateSlots,
  row: Pick<QueueRow, 'rules' | 'orderId'>,
  context: HeadContext,
): boolean {
  return headFits(printer, plate, row, context).every(({ fit }) => fit !== 'colour');
}

/**
 * Why the filament on a printer needs a person before a row's plate starts (spec 6.5a, 10.4):
 * `filament_unmapped` for a slot whose profile has no links, unless the list of its head names the
 * profile, and `filament_not_linked` when a head begins with a filament of the right material that
 * is not linked to the profile.
 */
export function confirmsFilament(
  printer: HeadsPrinter,
  plate: PlateSlots,
  row: Pick<QueueRow, 'rules' | 'orderId'>,
  context: HeadContext,
): ConfirmReason[] {
  const reasons = new Set<ConfirmReason>();
  for (const { holds, used, begins, fit } of headFits(printer, plate, row, context)) {
    const listed = new Set((holds.untracked ?? []).map((entry) => entry.filamentProfileId));
    for (const slot of used) {
      const asks = slot === begins && fit === 'confirm';
      if (slot.compatibleFilamentIds !== null) {
        if (asks) reasons.add('filament_not_linked');
      } else if (asks || !listed.has(slot.filamentProfileId)) reasons.add('filament_unmapped');
    }
  }
  return [...reasons];
}

/**
 * When the tracked spools of a plate may run out in a print from `printAt` to `endsAt` (untracked
 * filament per head design 10.5): a period per head whose spool is short, the first to begin first.
 * `densityOf` gives the density a gram of a filament has on the printer (corrected grams design);
 * without it the plate takes the slicer's grams.
 */
export function headRunouts(
  printer: HeadFilament & Pick<SchedulerPrinter, 'tools'>,
  plate: Pick<PlateFilament, 'slots' | 'grams'>,
  fullSpoolG: number,
  printAt: Date,
  endsAt: Date,
  densityOf: DensityOf = () => null,
): Span[] {
  const heads = headsForSlots(printer, plate.slots);
  return heads
    .flatMap(({ holds, slots }) => {
      const density = densityOf(holds.spool?.filamentId ?? null);
      const slicerG = slots.reduce((grams, slot) => grams + slot.grams, 0);
      const needG = slots.reduce(
        (grams, slot) => grams + neededG(slot.grams, slot.slicerDensity, density),
        0,
      );
      const period = runoutPeriod({
        printAt,
        endsAt,
        plateG: heads.length === 1 && slicerG > 0 ? (plate.grams * needG) / slicerG : needG,
        remainingG: holds.spool?.remainingG ?? null,
        wholeG: holds.spool?.initialG ?? fullSpoolG,
      });
      return period === null ? [] : [period];
    })
    .sort((a, b) => a.from.getTime() - b.from.getTime());
}
