import {
  type Decision,
  decide,
  likelyDecisions,
  type Reservation,
  type SchedulerInput,
  type SchedulerMode,
} from '@plastic-barrel/core';
import { LASER_MOUSE_FILAMENTS, laserMouse } from '@plastic-barrel/core/testing';
import { describe, expect, it } from 'vitest';
import {
  decisionOut,
  decisionsOut,
  orderWhy,
  reservedStartsOut,
  type SlotProfiles,
} from './scheduler-decisions.ts';

const noProfiles: SlotProfiles = {
  slots: async () => [],
  thumbnailUrl: async () => null,
  colourNames: async () => new Map(),
};

/** The loop's last run, as a source of decisions, over `input`. */
function source(input: SchedulerInput, mode: SchedulerMode = 'shadow') {
  const decided = decide(input);
  return {
    decisions: () =>
      new Map(decided.map((decision): [string, Decision] => [decision.printerId, decision])),
    input: () => input,
    mode: () => mode,
    atRisk: () => new Set<string>(['laser-mice']),
    likely: () => likelyDecisions(input, decided),
  };
}

/** Luna prints a plate that ends in an hour; the rest of the example as it is. */
function lunaPrinting(): SchedulerInput {
  const base = laserMouse();
  return {
    ...base,
    printers: base.printers.map((printer) =>
      printer.id === 'luna'
        ? {
            ...printer,
            state: {
              kind: 'busy',
              endsAt: new Date(base.now.getTime() + 3_600_000),
              plateId: null,
              parts: [],
              paused: false,
            },
          }
        : printer,
    ),
  };
}

function reservationFor(printerId: string, plateId: string, confirmed: boolean): Reservation {
  const at = new Date('2026-11-14T08:00:00Z');
  return {
    printerId,
    plateId,
    versionId: `${plateId}-v1`,
    orderId: 'laser-mice',
    allocation: [],
    heatAt: at,
    printAt: at,
    endsAt: at,
    awaitsConfirmation: true,
    confirmedAt: confirmed ? at : null,
    confirmedById: null,
    confirmedBy: null,
    frozen: confirmed,
    preheatSentAt: null,
    decision: {},
    createdAt: at,
  };
}

describe('decisionOut', () => {
  it('shows a start with its plate, rule and explanation', async () => {
    const out = await decisionOut(source(laserMouse()), 'luna', undefined, noProfiles);
    expect(out).toMatchObject({
      printerId: 'luna',
      mode: 'shadow',
      kind: 'start',
      wait: null,
      measure: null,
      start: {
        plate: {
          plateId: 'mouse-bodies',
          plateName: 'Laser mouse bodies x4',
          orderId: 'laser-mice',
        },
        confirmation: null,
        unmappedSlots: [],
        loadedSpool: { material: 'PLA' },
      },
    });
    expect(out?.explanation[0]).toContain('Laser mouse bodies x4');
  });

  it('gives each plate its grams and thumbnail', async () => {
    const profiles: SlotProfiles = {
      ...noProfiles,
      thumbnailUrl: async (versionId) => `/api/plate-versions/${versionId}/files/thumbnail`,
    };
    const input = laserMouse();
    const out = await decisionOut(source(input), 'luna', undefined, profiles);
    const plate = input.plates.find((candidate) => candidate.id === 'mouse-bodies');
    expect(out?.likely).toBe(false);
    expect(out?.start?.plate).toMatchObject({
      grams: plate?.filamentG,
      thumbnailUrl: '/api/plate-versions/mouse-bodies-v1/files/thumbnail',
    });
  });

  it('answers a printing printer with its likely decision', async () => {
    const out = await decisionOut(source(lunaPrinting()), 'luna', undefined, noProfiles);
    expect(out).toMatchObject({ printerId: 'luna', kind: 'start', likely: true });
    expect(out?.start?.plate.plateId).toBe('mouse-bodies');
  });

  it('shows a wait with its one reason', async () => {
    const out = await decisionOut(source(laserMouse()), 'tiger', undefined, noProfiles);
    expect(out).toMatchObject({
      kind: 'wait',
      start: null,
      wait: { reason: 'no_matching_colour', text: null, stretch: null },
    });
  });

  it('carries the confirmation of the reservation of the same plate only', async () => {
    const decisions = source(laserMouse());
    const confirmed = reservationFor('luna', 'mouse-bodies', true);
    expect(
      (await decisionOut(decisions, 'luna', confirmed, noProfiles))?.start?.confirmation,
    ).toEqual({
      confirmedAt: confirmed.confirmedAt,
      confirmedBy: null,
    });
    const other = reservationFor('luna', 'scratching-post', true);
    expect(
      (await decisionOut(decisions, 'luna', other, noProfiles))?.start?.confirmation,
    ).toBeNull();
  });

  it('names the unlinked filament profiles of a start that awaits them', async () => {
    const base = laserMouse();
    const input: SchedulerInput = {
      ...base,
      plates: base.plates.map((plate) => ({
        ...plate,
        slots: plate.slots.map((slot) => ({ ...slot, compatibleFilamentIds: null })),
      })),
    };
    const profiles: SlotProfiles = {
      ...noProfiles,
      slots: async (versionId) =>
        versionId === 'mouse-bodies-v1' ? [{ slot: 0, id: 'pla-cat', name: 'Cat PLA' }] : [],
    };
    const out = await decisionOut(source(input), 'luna', undefined, profiles);
    expect(out?.start?.confirmationReasons).toContain('filament_unmapped');
    expect(out?.start?.unmappedSlots).toEqual([
      { slot: 0, filamentProfileId: 'pla-cat', filamentProfileName: 'Cat PLA' },
    ]);
  });

  it('names the colour of a Spoolman spool by its filament’s named colour, never by its code', async () => {
    const profiles: SlotProfiles = {
      ...noProfiles,
      colourNames: async () => new Map([[LASER_MOUSE_FILAMENTS.black, 'Midnight whisker']]),
    };
    const out = await decisionOut(source(laserMouse()), 'luna', undefined, profiles);
    expect(out?.start?.loadedSpool).toMatchObject({
      material: 'PLA',
      colourName: 'Midnight whisker',
    });
    const unnamed = await decisionOut(source(laserMouse()), 'luna', undefined, noProfiles);
    expect(unnamed?.start?.loadedSpool?.colourName).toBeNull();
  });

  it('has nothing while the scheduler is off or for an unknown printer', async () => {
    expect(
      await decisionOut(source(laserMouse(), 'off'), 'luna', undefined, noProfiles),
    ).toBeNull();
    expect(await decisionOut(source(laserMouse()), 'nobody', undefined, noProfiles)).toBeNull();
  });
});

describe('decisionsOut', () => {
  it('lists every decided printer in id order', async () => {
    const out = await decisionsOut(source(laserMouse()), [], noProfiles);
    expect(out.map((decision) => [decision.printerId, decision.kind])).toEqual([
      ['luna', 'start'],
      ['tiger', 'wait'],
    ]);
  });

  it('lists a printing printer’s likely decision with the others', async () => {
    const out = await decisionsOut(source(lunaPrinting()), [], noProfiles);
    expect(out.map((decision) => [decision.printerId, decision.likely])).toEqual([
      ['luna', true],
      ['tiger', false],
    ]);
  });
});

describe('reservedStartsOut', () => {
  it('shows a reserved start while the printer’s decision is a likely one', () => {
    const held = { ...reservationFor('luna', 'mouse-bodies', true), decision: { powerWaitS: 600 } };
    expect(reservedStartsOut(source(lunaPrinting(), 'on'), [held])).toEqual([
      {
        printerId: 'luna',
        plateId: 'mouse-bodies',
        plateName: 'Laser mouse bodies x4',
        heatAt: held.heatAt,
        printAt: held.printAt,
        endsAt: held.endsAt,
        waitsForPower: true,
        awaitsConfirmation: true,
        confirmation: { confirmedAt: held.confirmedAt, confirmedBy: null },
        preheatSentAt: null,
      },
    ]);
  });

  it('takes the power wait of the last run’s decision for the same plate', () => {
    const held = { ...reservationFor('luna', 'mouse-bodies', true), decision: { powerWaitS: 600 } };
    // The example has no power sources: the last run's start waits for none.
    expect(reservedStartsOut(source(laserMouse(), 'on'), [held])[0]?.waitsForPower).toBe(false);
  });

  it('reads a start recorded before power waits were as not waiting', () => {
    const held = reservationFor('luna', 'mouse-bodies', false);
    expect(reservedStartsOut(source(lunaPrinting(), 'on'), [held])[0]).toMatchObject({
      waitsForPower: false,
      confirmation: null,
    });
  });

  it('has none while the scheduler is off', () => {
    const held = reservationFor('luna', 'mouse-bodies', false);
    expect(reservedStartsOut(source(laserMouse(), 'off'), [held])).toEqual([]);
  });
});

describe('orderWhy', () => {
  it('names the printers whose next plate serves the order', () => {
    expect(orderWhy(source(laserMouse()), 'laser-mice')).toMatchObject({
      orderId: 'laser-mice',
      atRisk: true,
      mode: 'shadow',
      printers: [{ printerId: 'luna', role: 'chosen', plate: { plateId: 'mouse-bodies' } }],
    });
  });

  it('is empty for an order no printer weighed', () => {
    expect(orderWhy(source(laserMouse()), 'scratching-posts')).toMatchObject({
      atRisk: false,
      printers: [],
    });
  });
});
