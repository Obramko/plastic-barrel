import { describe, expect, it } from 'vitest';
import { waitingToStart } from './status.ts';

describe('waitingToStart', () => {
  it('names printers with a start under way that does not print yet', () => {
    const runs = [
      { printerId: 'smudge', state: 'uploading' },
      { printerId: 'luna', state: 'preheating' },
      { printerId: 'oscar', state: 'printing' },
      { printerId: null, state: 'starting' },
    ];
    expect(waitingToStart(runs)).toEqual(new Set(['smudge', 'luna']));
  });

  it('names none without an answer', () => {
    expect(waitingToStart(undefined)).toEqual(new Set());
  });
});
