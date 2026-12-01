import { describe, expect, it } from 'vitest';
import { kindCell, withKindCell } from './routing.ts';

describe('kind overrides by cell', () => {
  it('reads the delivery of one kind in one channel, null where the shelf decides', () => {
    const text = 'printer_offline:telegram=silent,print_finished:google-chat=off';
    expect(kindCell(text, 'printer_offline', 'telegram')).toBe('silent');
    expect(kindCell(text, 'printer_offline', 'google-chat')).toBeNull();
    expect(kindCell('', 'print_finished', 'telegram')).toBeNull();
  });

  it('reads nothing from a text that is not a list of overrides', () => {
    expect(kindCell('nonsense', 'printer_offline', 'telegram')).toBeNull();
  });

  it('sets a cell, keeping the kinds in their usual order', () => {
    const text = withKindCell(
      'printer_offline:telegram=silent',
      'print_finished',
      'telegram',
      'off',
    );
    expect(text).toBe('print_finished:telegram=off,printer_offline:telegram=silent');
  });

  it('changes a cell that is set', () => {
    expect(
      withKindCell('printer_offline:telegram=silent', 'printer_offline', 'telegram', 'ring'),
    ).toBe('printer_offline:telegram=ring');
  });

  it('gives a cell back to its shelf', () => {
    const text = 'printer_offline:telegram=silent,printer_offline:google-chat=off';
    expect(withKindCell(text, 'printer_offline', 'telegram', null)).toBe(
      'printer_offline:google-chat=off',
    );
  });
});
