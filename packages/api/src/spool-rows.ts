import {
  compatibility,
  type FarmRuntime,
  type FilamentProfile,
  markReader,
  materialKey,
  nextChangeSlot,
  type PrintRun,
  printingSlot,
  type SpoolLink,
  type SpoolmanDirectory,
  type SpoolRow,
  slotColourCheck,
  stockWeightOf,
} from '@plastic-barrel/core';
import type {
  ColourRepository,
  EffectRepository,
  OrderRepository,
  PlateRepository,
} from '@plastic-barrel/db';

export interface SpoolRowsDeps {
  farm: Pick<FarmRuntime, 'views' | 'heldSpools'>;
  colours: Pick<ColourRepository, 'listNamed' | 'namedFilaments'>;
  effects: Pick<EffectRepository, 'list' | 'marks'>;
  spoolman: Pick<SpoolmanDirectory, 'spools' | 'filaments'>;
}

/**
 * The farm's spools that are not archived, each with the printer it is on and how its filament
 * stands to `profile`, in Spoolman's order.
 */
export async function spoolRows(
  deps: SpoolRowsDeps,
  profile: Pick<FilamentProfile, 'filamentIds' | 'material'> | null,
): Promise<SpoolRow[]> {
  const spools = (await deps.spoolman.spools()) ?? [];
  const filaments = new Map(
    ((await deps.spoolman.filaments()) ?? []).map((filament) => [filament.id, filament]),
  );
  const names = new Map((await deps.colours.listNamed()).map((c) => [c.id, c.name]));
  const namedOf = new Map<string, string>();
  for (const [colourId, ids] of await deps.colours.namedFilaments()) {
    for (const id of ids) namedOf.set(id, names.get(colourId) ?? '');
  }
  const markOf = markReader(await deps.effects.list(), await deps.effects.marks());
  const onPrinter = new Map<string, { id: string; name: string; printing: boolean }>();
  for (const view of deps.farm.views()) {
    const printing = ['heating', 'printing', 'paused'].includes(view.state);
    for (const spool of [view.spool, ...(view.tools ?? []).map((tool) => tool.spool)]) {
      if (spool?.source !== 'spoolman' || spool.id === null) continue;
      onPrinter.set(spool.id, { id: view.id, name: view.name, printing });
    }
  }
  for (const view of deps.farm.views()) {
    const printing = ['heating', 'printing', 'paused'].includes(view.state);
    for (const spoolId of deps.farm.heldSpools(view.id)) {
      onPrinter.set(spoolId, { id: view.id, name: view.name, printing });
    }
  }
  const linkOf = (filamentId: string, material: string): SpoolLink => {
    if (profile === null) return 'unknown';
    const known = compatibility(profile.filamentIds, filamentId);
    if (known !== 'not_linked') return known;
    return materialKey(material) === materialKey(profile.material)
      ? 'not_linked'
      : 'other_material';
  };
  return spools.flatMap((spool) => {
    const filament = filaments.get(spool.filamentId);
    if (filament === undefined) return [];
    const { spoolmanG, correction } = stockWeightOf(spool);
    return [
      {
        id: spool.id,
        filament: {
          ...filament,
          namedColour: namedOf.get(filament.id) ?? null,
          ...markOf(filament.id),
        },
        remainingG: spool.remainingG,
        spoolmanG,
        correction,
        comment: spool.comment ?? null,
        state: spool.usedG > 0 ? 'started' : 'new',
        link: linkOf(filament.id, filament.material),
        printer: onPrinter.get(spool.id) ?? null,
      },
    ];
  });
}

/**
 * The slot of a paused run a spool goes to: the one the filament change it waits at leads to, else
 * the one printing now. With it, what the file says of that slot and what the colour rules of the
 * run's orders take there; null for a run that is not paused or prints no plate version.
 */
export async function pausedSlot(
  deps: {
    farm: Pick<FarmRuntime, 'view'>;
    plates: Pick<PlateRepository, 'version'>;
    orders: Pick<OrderRepository, 'shelf'>;
    spoolman: Pick<SpoolmanDirectory, 'filaments'>;
  },
  run: PrintRun,
) {
  if (run.state !== 'paused' || run.versionId === null) return null;
  const version = await deps.plates.version(run.versionId);
  if (version === null) return null;
  const activeTool =
    run.printerId === null ? null : (deps.farm.view(run.printerId)?.snapshot.activeTool ?? null);
  const slot = run.atChange ? nextChangeSlot(run, version) : printingSlot(run, version, activeTool);
  const shelf = await deps.orders.shelf();
  const filaments = await deps.spoolman.filaments();
  const inFile = version.slots.find((entry) => entry.slot === slot);
  return {
    slot,
    profileId: inFile?.filamentProfileId ?? null,
    grams: inFile?.grams ?? null,
    slicerDensity: inFile?.slicerDensity,
    nozzleC: inFile?.nozzleC ?? null,
    colours: slotColourCheck({
      slot,
      roles: version.roles,
      allocation: run.allocation,
      orders: shelf.orders,
      world: (orderId) => ({ ...shelf.world(orderId), filaments }),
      namedOf: shelf.namedOf,
    }),
  };
}
