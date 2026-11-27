import { describe, expect, it } from 'vitest';
import type { VisitForecast } from './events-client.ts';
import { nextVisitsOf, waitingToStart } from './status.ts';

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

describe('nextVisitsOf', () => {
  const visit = (locationId: string, at: string, userIds: string[], printerIds: string[]) => ({
    locationId,
    at,
    userIds,
    printers: printerIds.map((printerId) => ({ printerId })),
  });
  const forecast = {
    locations: [
      {
        locationId: 'attic',
        visits: [visit('attic', '2026-10-27T23:10:00.000Z', ['u1', 'u9'], ['p1', 'p2'])],
      },
      { locationId: 'porch', visits: [visit('porch', '2026-10-27T22:00:00.000Z', [], ['p3'])] },
    ],
  } as unknown as VisitForecast;
  const printers = new Map([
    ['p1', 'Luna'],
    ['p2', 'Tiger'],
  ]);
  const people = new Map([['u1', 'Whiskers']]);

  it('names the people and printers of every location’s visits, an unknown one as “…”', () => {
    expect(nextVisitsOf(forecast, printers, people, null)).toEqual([
      { at: '2026-10-27T23:10:00.000Z', people: ['Whiskers', '…'], printers: ['Luna', 'Tiger'] },
      { at: '2026-10-27T22:00:00.000Z', people: [], printers: ['…'] },
    ]);
  });

  it('keeps to the location a group chat follows', () => {
    expect(nextVisitsOf(forecast, printers, people, 'porch')).toEqual([
      { at: '2026-10-27T22:00:00.000Z', people: [], printers: ['…'] },
    ]);
  });
});
