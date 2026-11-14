import { describe, expect, it } from 'vitest';
import {
  allocate,
  candidatesFor,
  colourFit,
  demandOf,
  partFit,
  startsByHandOnly,
  waitReasonFor,
} from './candidates.ts';
import { decide } from './decide.ts';
import { explain } from './explain.ts';
import {
  bodyPlate,
  bodyRule,
  F,
  laserMouse,
  mouseOrder,
  spool,
  WHOLE_MICE,
} from './fixtures/laser-mouse.ts';
import type { SchedulerPrinter, SpareSpool, StartDecision } from './model.ts';

const input = laserMouse();
const luna = input.printers[0] as SchedulerPrinter;
const tiger = input.printers[1] as SchedulerPrinter;
const withSpool = (filamentId: string | null, overrides = {}) => ({
  ...luna,
  spool: spool(filamentId, overrides),
});
const fit = (
  printer: SchedulerPrinter,
  plate = bodyPlate(),
  rule = bodyRule(),
  spares: SpareSpool[] = [],
) => colourFit(printer, plate, mouseOrder('o', rule), spares);
const spare = (filamentId: string, material = 'PLA'): SpareSpool => ({
  id: `spare-${filamentId}`,
  filamentId,
  material,
  remainingG: 1000,
});

describe('colour in the engine', () => {
  it('a black spool fits a body rule of grey or black', () => {
    expect(fit(luna)).toBe('fits');
  });

  it('a blue spool waits no_matching_colour', () => {
    expect(fit(tiger)).toBe('no');
    expect(candidatesFor(tiger, input, demandOf(input.orders))).toEqual([]);
    expect(waitReasonFor(tiger, input, demandOf(input.orders))).toBe('no_matching_colour');
  });

  it('a slot whose profile has no links needs a person', () => {
    expect(fit(luna, bodyPlate({}, { compatibleFilamentIds: null }))).toBe('needs_person');
  });

  it('a two-slot laser mouse plate needs a person', () => {
    const order = {
      ...mouseOrder('whole'),
      demand: [
        { partId: 'mouse', count: 4, perKit: 1, roles: [{ ...bodyRule(), roleId: 'mouse-body' }] },
      ],
    };
    expect(colourFit(luna, WHOLE_MICE, order, [])).toBe('needs_person');
  });

  it('without mixing a short spool needs a spare in its group', () => {
    const short = withSpool(F.black, { remainingG: 10 });
    expect(fit(short)).toBe('no');
    expect(fit(short, bodyPlate(), bodyRule(), [spare(F.grey)])).toBe('no');
    expect(fit(short, bodyPlate(), bodyRule(), [spare(F.black2)])).toBe('fits');
  });

  it('a black spare of a filament the slot’s profile is not linked to is no spare', () => {
    const short = withSpool(F.black, { remainingG: 10 });
    const rule = bodyRule({ accepts: [[F.black, F.black2, 'f-black-unlinked']] });
    expect(fit(short, bodyPlate(), rule, [spare('f-black-unlinked')])).toBe('no');
  });

  it('with mixing any spare the role accepts will do', () => {
    const short = withSpool(F.black, { remainingG: 10 });
    expect(fit(short, bodyPlate(), bodyRule({ mixing: true }), [spare(F.grey)])).toBe('fits');
  });

  it('a manual filament fits only a role without a rule', () => {
    const manual = withSpool(null);
    const unlinked = bodyPlate({}, { compatibleFilamentIds: null });
    expect(fit(manual, unlinked)).toBe('no');
    expect(fit(manual, unlinked, bodyRule({ accepts: null, materials: null }))).toBe(
      'needs_person',
    );
    expect(fit(manual, bodyPlate(), bodyRule({ accepts: null, materials: null }))).toBe('no');
  });

  it('a manual PLA filament fits an any-filament PLA rule', () => {
    const manual = withSpool(null);
    const unlinked = bodyPlate({}, { compatibleFilamentIds: null });
    expect(fit(manual, unlinked, bodyRule({ accepts: null, materials: ['pla'] }))).not.toBe('no');
  });

  it('a PLA-only rule refuses a plate whose slot is PETG, and a rule of PLA and PETG takes it', () => {
    const petgPlate = bodyPlate({}, { material: 'PETG' });
    expect(fit(luna, petgPlate)).toBe('no');
    expect(fit(luna, petgPlate, bodyRule({ materials: ['PLA', 'PETG'] }))).toBe('fits');
  });

  it('a PLA-only rule with any filament refuses a PETG spool', () => {
    const petgSpool = withSpool(F.black, { material: 'PETG' });
    expect(fit(petgSpool, bodyPlate(), bodyRule({ accepts: null }))).toBe('no');
  });

  it('Any material takes every slot and spool', () => {
    const petg = withSpool(F.black, { material: 'PETG' });
    const petgPlate = bodyPlate({}, { material: 'PETG' });
    expect(fit(petg, petgPlate, bodyRule({ materials: null }))).toBe('fits');
  });

  it('a black spool gives the body to the order that accepts black and skips the order that wants grey only', () => {
    const greyOnly = mouseOrder('grey-only', bodyRule({ accepts: [[F.grey]] }));
    const blackOk = mouseOrder('black-ok');
    const orders = [greyOnly, blackOk];
    const allocation = allocate(
      luna,
      bodyPlate(),
      { ...input, orders },
      demandOf(orders),
      new Set(),
    );
    expect(allocation).toEqual([{ orderId: 'black-ok', parts: { 'mouse-body': 4 } }]);
  });

  it('a plate whose parts every printer-queue order’s colours refuse is no candidate', () => {
    const greyOnly = mouseOrder('grey-only', bodyRule({ accepts: [[F.grey]] }));
    expect(candidatesFor(luna, { ...input, orders: [greyOnly] }, demandOf([greyOnly]))).toEqual([]);
  });

  it('a start that needs a person carries its reasons and explains them', () => {
    const unlinked = { ...input, plates: [bodyPlate({}, { compatibleFilamentIds: null })] };
    const start = decide(unlinked).find(
      (decision): decision is StartDecision =>
        decision.kind === 'start' && decision.printerId === 'luna',
    );
    expect(start?.confirmationReasons).toEqual(['filament_unmapped']);
    expect(start?.awaitsConfirmation).toBe(true);
    const lines = explain(start as StartDecision, unlinked, (at) => at.toISOString());
    expect(lines).toContain('filament profile has no compatible filaments yet');
    const twoSlots = {
      ...input,
      plates: [WHOLE_MICE],
      orders: [
        {
          ...mouseOrder('whole'),
          demand: [{ partId: 'mouse', count: 4, perKit: 1, roles: [] }],
        },
      ],
    };
    const several = decide(twoSlots).find(
      (decision): decision is StartDecision =>
        decision.kind === 'start' && decision.printerId === 'luna',
    );
    expect(several?.confirmationReasons).toEqual(['pause_change']);
    expect(explain(several as StartDecision, twoSlots, (at) => at.toISOString())).toContain(
      'the plate has a filament change at a pause; a person confirms the start',
    );
    const waiting = decide(input).find((decision) => decision.printerId === 'tiger');
    expect(waiting).toMatchObject({ kind: 'wait', reason: 'no_matching_colour' });
    expect(explain(waiting as never, input, (at) => at.toISOString()).join(' ')).toContain(
      "no loaded filament matches the order's colours",
    );
  });

  it('a part fits only through the roles the plate maps', () => {
    expect(partFit(luna, bodyPlate(), mouseOrder('o'), 'mouse-body', [])).toBe('fits');
  });
});

describe('how each slot is fed', () => {
  const whole = (feed: 'tool' | 'pause' | 'unit') => ({
    ...WHOLE_MICE,
    slots: WHOLE_MICE.slots.map((slot) => ({ ...slot, feed })),
  });
  const inputWith = (plate: typeof WHOLE_MICE) => ({
    ...input,
    plates: [plate],
    orders: [
      { ...mouseOrder('whole'), demand: [{ partId: 'mouse', count: 4, perKit: 1, roles: [] }] },
    ],
  });
  const startOf = (decisions: ReturnType<typeof decide>) =>
    decisions.find(
      (decision): decision is StartDecision =>
        decision.kind === 'start' && decision.printerId === 'luna',
    );

  it('a pause plate awaits a confirmation with pause_change', () => {
    const start = startOf(decide(inputWith(whole('pause'))));
    expect(start?.awaitsConfirmation).toBe(true);
    expect(start?.confirmationReasons).toEqual(['pause_change']);
  });

  it('a pause plate judges only the first slot by the spool loaded', () => {
    const pinkEars = {
      ...mouseOrder('pink'),
      demand: [
        {
          partId: 'mouse',
          count: 4,
          perKit: 1,
          roles: [
            { roleId: 'mouse-body', materials: ['PLA'], accepts: null, mixing: true },
            { roleId: 'mouse-ears', materials: ['PLA'], accepts: [[F.pink]], mixing: false },
          ],
        },
      ],
    };
    const grey = withSpool(F.grey);
    expect(partFit(grey, whole('pause'), pinkEars, 'mouse', [])).toBe('needs_person');
  });

  it('a pause plate whose first slot does not link the spool is refused, not sent to a person', () => {
    const other = withSpool(F.pink);
    const whole2 = {
      ...mouseOrder('whole'),
      demand: [{ partId: 'mouse', count: 4, perKit: 1, roles: [] }],
    };
    expect(partFit(other, whole('pause'), whole2, 'mouse', [])).toBe('no');
  });

  it('a two-tool plate is never a candidate and explain says starts by hand only', () => {
    const twoTools = inputWith(whole('tool'));
    expect(startsByHandOnly(whole('tool'))).toBe(true);
    expect(candidatesFor(luna, twoTools, demandOf(twoTools.orders))).toEqual([]);
    const waiting = decide(twoTools).find((decision) => decision.printerId === 'luna');
    expect(waiting).toMatchObject({ kind: 'wait', reason: 'starts_by_hand_only' });
    expect(explain(waiting as never, twoTools, (at) => at.toISOString()).join(' ')).toContain(
      'start by hand only',
    );
  });

  it('a plate on a multi-material unit is never a candidate', () => {
    const unit = inputWith(whole('unit'));
    expect(candidatesFor(luna, unit, demandOf(unit.orders))).toEqual([]);
  });

  it('a one-slot plate needs no confirmation', () => {
    expect(startsByHandOnly(bodyPlate())).toBe(false);
    const start = startOf(decide(input));
    expect(start?.confirmationReasons).toEqual([]);
  });
});
