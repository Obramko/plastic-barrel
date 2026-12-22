import { describe, expect, it } from 'vitest';
import type { VisitForecast } from './events-client.ts';
import { nextVisitsOf, printerStatuses, waitingToStart } from './status.ts';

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

describe('printerStatuses', () => {
  const NOW = new Date('2026-10-26T12:00:00Z');
  const printer = (id: string, state: string, running: object | null = null) => ({
    id,
    state,
    snapshot: {
      connection: 'online',
      klippy: 'ready',
      job: { state: 'standby' },
      heaters: [{ target: state === 'heating' ? 60 : 0 }],
    },
    bedLevel: { running },
  });

  it('tells a start, stray heat and a bed measurement apart', () => {
    const printers = [
      printer('smudge', 'idle'),
      printer('luna', 'heating'),
      printer('oscar', 'heating'),
      printer('tiger', 'heating', { trigger: 'manual' }),
    ];
    const runs = [
      { printerId: 'smudge', state: 'uploading' },
      { printerId: 'luna', state: 'preheating' },
    ];
    expect(
      printerStatuses(printers, runs, NOW).map(({ id, strayHeat, waitsToStart, measuring }) => ({
        id,
        strayHeat,
        waitsToStart,
        measuring,
      })),
    ).toEqual([
      { id: 'smudge', strayHeat: false, waitsToStart: true, measuring: false },
      { id: 'luna', strayHeat: false, waitsToStart: true, measuring: false },
      { id: 'oscar', strayHeat: true, waitsToStart: false, measuring: false },
      { id: 'tiger', strayHeat: true, waitsToStart: false, measuring: true },
    ]);
  });

  it('calls the heat of a printer’s own preparation no stray heat, until it runs out', () => {
    const prepared = {
      ...printer('oscar', 'heating'),
      preparedUntil: '2026-10-26T12:03:00.000Z',
    };
    const stray = (now: string) =>
      printerStatuses([prepared], [], new Date(now)).map((one) => one.strayHeat);
    expect(stray('2026-10-26T12:02:59.000Z')).toEqual([false]);
    expect(stray('2026-10-26T12:03:00.000Z')).toEqual([true]);
  });

  it('calls no heat stray without the runs', () => {
    expect(printerStatuses([printer('oscar', 'heating')], undefined, NOW)[0]?.strayHeat).toBe(
      false,
    );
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
