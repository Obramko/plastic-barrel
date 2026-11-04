import { describe, expect, it } from 'vitest';
import {
  allocate,
  candidatesFor,
  colourFit,
  demandOf,
  partFit,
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
      demand: [{ partId: 'mouse', count: 4, roles: [{ ...bodyRule(), roleId: 'mouse-body' }] }],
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
          demand: [{ partId: 'mouse', count: 4, roles: [] }],
        },
      ],
    };
    const several = decide(twoSlots).find(
      (decision): decision is StartDecision =>
        decision.kind === 'start' && decision.printerId === 'luna',
    );
    expect(several?.confirmationReasons).toEqual(['several_slots']);
    expect(explain(several as StartDecision, twoSlots, (at) => at.toISOString())).toContain(
      'the plate needs several filaments; a person confirms the start',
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
