import type { PartDemand, PlateRole, PlateSlot } from '../model.ts';

/** The orange PLA filament every fixture printer has loaded. */
export const ORANGE_PLA = 'orange-pla';

/**
 * One slot of `material` linked to the orange PLA filament, printing every part the plate yields;
 * a part's single colour is `<part>:colour`.
 */
export function oneSlot(
  yields: Record<string, number>,
  filamentG: number,
  material = 'PLA',
  compatibleFilamentIds: string[] | null = [ORANGE_PLA],
): { slots: PlateSlot[]; roles: PlateRole[] } {
  return {
    slots: [
      {
        slot: 0,
        filamentProfileId: 'cat-pla',
        compatibleFilamentIds,
        material,
        filamentG,
        feed: 'tool',
      },
    ],
    roles: Object.keys(yields).map((partId) => ({ partId, roleId: `${partId}:colour`, slot: 0 })),
  };
}

/** Demand of any colour and any material, by part. */
export function anyColour(counts: Record<string, number>): PartDemand[] {
  return Object.entries(counts).map(([partId, count]) => ({ partId, count, perKit: 1, roles: [] }));
}
