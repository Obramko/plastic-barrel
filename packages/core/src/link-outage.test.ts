import { describe, expect, it } from 'vitest';
import { OUTAGE_WINDOW_MS, outageGroup, type PrinterLink } from './link-outage.ts';

const at = (s: number) => new Date(Date.parse('2026-11-28T12:00:00Z') + s * 1000);
const up = (id: string): PrinterLink => ({ id, online: true, droppedAt: null });
const down = (id: string, s: number): PrinterLink => ({ id, online: false, droppedAt: at(s) });

describe('outageGroup', () => {
  it('names the printers that all dropped within the window', () => {
    expect(outageGroup([down('tiger', 0), down('mittens', 20), down('whiskers', 90)])).toEqual([
      'tiger',
      'mittens',
      'whiskers',
    ]);
  });

  it('is null while any printer of the location still answers', () => {
    expect(outageGroup([down('tiger', 0), down('mittens', 5), up('whiskers')])).toBeNull();
  });

  it('is null for a single printer', () => {
    expect(outageGroup([down('tiger', 0)])).toBeNull();
    expect(
      outageGroup([down('tiger', 0), { id: 'kitten', online: false, droppedAt: null }]),
    ).toBeNull();
  });

  it('leaves out a printer that dropped long before the others', () => {
    const window = OUTAGE_WINDOW_MS / 1000;
    expect(
      outageGroup([down('tiger', -3600), down('mittens', 0), down('whiskers', window)]),
    ).toEqual(['mittens', 'whiskers']);
  });

  it('is null when the drops are spread wider than the window', () => {
    const window = OUTAGE_WINDOW_MS / 1000;
    expect(outageGroup([down('tiger', 0), down('mittens', window + 1)])).toBeNull();
  });

  it('ignores printers that have not been online since the server started', () => {
    const never: PrinterLink = { id: 'kitten', online: false, droppedAt: null };
    expect(outageGroup([never, down('tiger', 0), down('mittens', 3)])).toEqual([
      'tiger',
      'mittens',
    ]);
  });
});
