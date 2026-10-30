import { describe, expect, it } from 'vitest';
import { printer } from '../test/fixtures.ts';
import type { PrinterView } from './api.ts';
import { printersWithProblems } from './printerBadge.ts';

const bedWarning = (id: string): PrinterView['warnings'][number] => ({
  id,
  condition: 'bed_out_of_level',
  subject: null,
  severity: 'warning',
  message: 'Bed deviation 0.67 mm, limit 0.5',
  value: 0.67,
  raisedAt: '2026-10-26T20:00:00Z',
});

const warnings = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    bedWarning(`00000000-0000-4000-8000-00000000010${index}`),
  );

const needsCheck = { reason: 'klipper_error' };

/** A printer the farm cannot reach; its warnings and needs-check are left over from before. */
const cut = (
  connection: PrinterView['snapshot']['connection'],
  overrides: Partial<PrinterView> = {},
): PrinterView => {
  const base = printer({ state: 'offline', ...overrides });
  return { ...base, snapshot: { ...base.snapshot, connection } };
};
const offline = (overrides: Partial<PrinterView> = {}) => cut('unreachable', overrides);

describe('printersWithProblems', () => {
  it('counts a printer with three warnings once, next to one with a needs-check', () => {
    const views = [
      printer({ name: 'Mittens', warnings: warnings(3) }),
      printer({ name: 'Luna', needsCheck }),
      printer({ name: 'Whiskers' }),
    ];
    expect(printersWithProblems(views)).toBe(2);
  });

  it('counts a printer in the error state', () => {
    expect(printersWithProblems([printer({ name: 'Luna', state: 'error' })])).toBe(1);
  });

  it('counts a printer that dropped offline, once, however much else is wrong with it', () => {
    expect(printersWithProblems([offline({ name: 'Mittens' })])).toBe(1);
    expect(printersWithProblems([cut('auth_failed', { name: 'Luna' })])).toBe(1);
    const views = [
      offline({ name: 'Socks', needsCheck, warnings: warnings(2) }),
      printer({ name: 'Whiskers' }),
    ];
    expect(printersWithProblems(views)).toBe(1);
  });

  it('does not count a printer still connecting for the first time', () => {
    expect(printersWithProblems([cut('connecting', { name: 'Mittens' })])).toBe(0);
  });

  it('does not count a printer whose Klipper is only starting up', () => {
    const starting = cut('online', { name: 'Mittens' });
    const view = { ...starting, snapshot: { ...starting.snapshot, klippy: 'startup' as const } };
    expect(printersWithProblems([view])).toBe(0);
  });

  it('does not count an offline printer out of service, but counts its warnings and needs-check', () => {
    const down = offline({ name: 'Socks', mode: 'out_of_service' });
    expect(printersWithProblems([down])).toBe(0);
    expect(printersWithProblems([{ ...down, warnings: warnings(1) }])).toBe(1);
    expect(printersWithProblems([{ ...down, needsCheck }])).toBe(1);
  });

  it('counts a printer online, out of service, with a warning', () => {
    const luna = printer({ name: 'Luna', mode: 'out_of_service', warnings: warnings(1) });
    expect(printersWithProblems([luna])).toBe(1);
  });

  it('does not count the error state of a printer out of service, but counts its warnings', () => {
    const broken = printer({ name: 'Socks', mode: 'out_of_service', state: 'error' });
    expect(printersWithProblems([broken])).toBe(0);
    expect(printersWithProblems([{ ...broken, warnings: warnings(1) }])).toBe(1);
  });

  it('is zero for no printers and for printers that are fine', () => {
    expect(printersWithProblems([])).toBe(0);
    expect(printersWithProblems([printer({ name: 'Luna' })])).toBe(0);
  });
});
