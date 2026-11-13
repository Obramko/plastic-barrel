import { describe, expect, it } from 'vitest';
import { weeklyPieces } from './WeekTracks.tsx';

describe('weeklyPieces', () => {
  it('draws a break as a pause inside the hours, not as a plain gap', () => {
    const pieces = weeklyPieces(
      [{ day: 1, from: '09:00', to: '18:00' }],
      [{ days: [1, 2], from: '12:40', to: '13:40' }],
    );
    expect(pieces[1]).toEqual([
      { from: 540, to: 760, tone: 'own' },
      { from: 820, to: 1080, tone: 'own' },
      { from: 760, to: 820, tone: 'break' },
    ]);
    // Tuesday has no hours, so its break draws nothing.
    expect(pieces[2]).toEqual([]);
  });
});
