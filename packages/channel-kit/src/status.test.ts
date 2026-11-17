import { describe, expect, it } from 'vitest';
import { waitingToStart } from './status.ts';

const held = (printerId: string, overrides: Record<string, unknown> = {}) => ({
  printerId,
  awaitsConfirmation: false,
  confirmation: null,
  ...overrides,
});

describe('waitingToStart', () => {
  it('names printers with a reserved start on Auto or a start under way', () => {
    const scheduler = {
      mode: 'on',
      reservations: [
        held('luna'),
        held('tom', { awaitsConfirmation: true }),
        held('ginger', {
          awaitsConfirmation: true,
          confirmation: { confirmedAt: '2026-10-27T21:00:00.000Z', confirmedBy: 'whiskers' },
        }),
      ],
    };
    const runs = [
      { printerId: 'smudge', state: 'uploading' },
      { printerId: 'oscar', state: 'printing' },
    ];
    expect(waitingToStart(scheduler, runs)).toEqual(new Set(['luna', 'ginger', 'smudge']));
  });

  it('counts no reserved start outside Auto, where nothing would start', () => {
    expect(waitingToStart({ mode: 'shadow', reservations: [held('luna')] }, [])).toEqual(new Set());
    expect(waitingToStart(undefined, undefined)).toEqual(new Set());
  });
});
