import {
  type Decision,
  decide,
  type Reservation,
  type SchedulerInput,
  type SchedulerMode,
} from '@plastic-barrel/core';
import { laserMouse } from '@plastic-barrel/core/testing';
import { describe, expect, it } from 'vitest';
import { decisionOut, decisionsOut, orderWhy, type SlotProfiles } from './scheduler-decisions.ts';

const noProfiles: SlotProfiles = { slots: async () => [] };

/** The loop's last run, as a source of decisions, over `input`. */
function source(input: SchedulerInput, mode: SchedulerMode = 'shadow') {
  const decided = decide(input);
  return {
    decisions: () =>
      new Map(decided.map((decision): [string, Decision] => [decision.printerId, decision])),
    input: () => input,
    mode: () => mode,
    atRisk: () => new Set<string>(['laser-mice']),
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
      slots: async (versionId) =>
        versionId === 'mouse-bodies-v1' ? [{ slot: 0, id: 'pla-cat', name: 'Cat PLA' }] : [],
    };
    const out = await decisionOut(source(input), 'luna', undefined, profiles);
    expect(out?.start?.confirmationReasons).toContain('filament_unmapped');
    expect(out?.start?.unmappedSlots).toEqual([
      { slot: 0, filamentProfileId: 'pla-cat', filamentProfileName: 'Cat PLA' },
    ]);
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
