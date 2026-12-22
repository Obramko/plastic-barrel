import type { Spool } from '../../spools.ts';
import type {
  PlateSlot,
  RoleRule,
  SchedulerInput,
  SchedulerOrder,
  SchedulerPlate,
  SchedulerPrinter,
} from '../model.ts';
import { kitPlates } from './kit-plates.ts';

/** Spoolman filament ids of the laser mouse farm. */
export const F = {
  black: 'f-black',
  black2: 'f-black-2',
  grey: 'f-grey',
  blue: 'f-blue',
  pink: 'f-pink',
  blackPetg: 'f-black-petg',
} as const;

const MIN = 60;

/** A plate of laser mouse bodies; one slot unless `slots` says otherwise. */
export function bodyPlate(
  overrides: Partial<SchedulerPlate> = {},
  slot: Partial<PlateSlot> = {},
): SchedulerPlate {
  return {
    id: 'mouse-bodies',
    versionId: 'mouse-bodies-v1',
    name: 'Laser mouse bodies x4',
    profileId: 'cat-0.4',
    requiredTags: [],
    durationS: 120 * MIN,
    filamentG: 60,
    bedTempC: 60,
    yields: { 'mouse-body': 4 },
    historyS: null,
    slots: [
      {
        slot: 0,
        filamentProfileId: 'cat-pla',
        compatibleFilamentIds: [F.black, F.black2, F.grey, F.blue],
        material: 'PLA',
        filamentG: 60,
        feed: 'tool',
        ...slot,
      },
    ],
    roles: [{ partId: 'mouse-body', roleId: 'body', slot: 0 }],
    ...overrides,
  };
}

/** The two-slot plate of whole mice: bodies from slot 0, ears from slot 1 (R24 needs a person). */
export const WHOLE_MICE: SchedulerPlate = {
  ...bodyPlate(),
  id: 'whole-mice',
  versionId: 'whole-mice-v1',
  name: 'Laser mice x4',
  yields: { mouse: 4 },
  slots: [
    {
      slot: 0,
      filamentProfileId: 'cat-pla',
      compatibleFilamentIds: [F.black, F.grey],
      material: 'PLA',
      filamentG: 50,
      feed: 'pause',
    },
    {
      slot: 1,
      filamentProfileId: 'cat-pla-pink',
      compatibleFilamentIds: [F.pink],
      material: 'PLA',
      filamentG: 10,
      feed: 'pause',
    },
  ],
  roles: [
    { partId: 'mouse', roleId: 'mouse-body', slot: 0 },
    { partId: 'mouse', roleId: 'mouse-ears', slot: 1 },
  ],
};

/** A body rule: grey or black PLA, unless overridden. */
export function bodyRule(overrides: Partial<RoleRule> = {}): RoleRule {
  return {
    roleId: 'body',
    materials: ['PLA'],
    accepts: [[F.grey], [F.black, F.black2]],
    ...overrides,
  };
}

export function mouseOrder(id: string, rule: RoleRule = bodyRule(), count = 8): SchedulerOrder {
  return {
    id,
    name: id,
    deadline: null,
    standing: false,
    runoutIdleMaxS: null,
    demand: [{ partId: 'mouse-body', count, perKit: 1, roles: [rule] }],
  };
}

export function spool(filamentId: string | null, overrides: Partial<Spool> = {}): Spool {
  return {
    id: `spool-${filamentId ?? 'manual'}`,
    filamentId,
    material: 'PLA',
    colour: 'black',
    remainingG: 1000,
    initialG: 1000,
    source: filamentId === null ? 'manual' : 'spoolman',
    ...overrides,
  };
}

/**
 * The kit farm with laser mice: Luna has a black spool and Tiger a blue one, both on the `cat-0.4`
 * profile and serving the wands queue, and the one order wants grey or black bodies.
 */
export function laserMouse(): SchedulerInput {
  const base = kitPlates();
  const printer = (name: string, filamentId: string): SchedulerPrinter => {
    const first = base.printers[0] as SchedulerPrinter;
    return {
      ...first,
      id: name.toLowerCase(),
      name,
      profileId: 'cat-0.4',
      spool: spool(filamentId),
    };
  };
  return {
    ...base,
    printers: [printer('Luna', F.black), printer('Tiger', F.blue)],
    plates: [bodyPlate()],
    orders: [mouseOrder('laser-mice')],
  };
}
