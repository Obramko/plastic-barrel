import { describe, expect, it } from 'vitest';
import { oneOffRemoveAt, oneOffStartBlock, oneOffVersion } from './one-off.ts';

const DAY = 24 * 60 * 60 * 1000;
const arrived = new Date('2026-11-01T10:00:00Z');

describe('oneOffStartBlock', () => {
  const fine = { profileId: 'cat-tower', mismatch: null, pauseChanges: [] };

  it('lets a file of a known profile with no pause changes start', () => {
    expect(oneOffStartBlock(fine)).toBeNull();
  });

  it('refuses a file whose profile the farm could not tell', () => {
    expect(oneOffStartBlock({ ...fine, profileId: null })).toBe('other_profile');
  });

  it('refuses a file sliced for another profile than the one it came through', () => {
    const mismatch = { slicedFor: 'Kitten Mini 0.6', sentThrough: 'Cat Tower 0.4' };
    expect(oneOffStartBlock({ ...fine, mismatch })).toBe('other_profile');
  });

  it('refuses a file that changes filament at a pause', () => {
    const pauseChanges = [{ toSlot: 1, share: 0.5, position: null }];
    expect(oneOffStartBlock({ ...fine, pauseChanges })).toBe('one_off_pause_change');
  });

  it('names the profile first when both apply', () => {
    const pauseChanges = [{ toSlot: 1, share: 0.5, position: null }];
    expect(oneOffStartBlock({ profileId: null, mismatch: null, pauseChanges })).toBe(
      'other_profile',
    );
  });
});

describe('oneOffRemoveAt', () => {
  it('is null when the farm keeps one-off files until they are deleted', () => {
    expect(
      oneOffRemoveAt({ keepDays: 0, arrivedAt: arrived, lastRunEndedAt: null, openRun: false }),
    ).toBeNull();
  });

  it('counts from arrival for a file that never printed', () => {
    const at = oneOffRemoveAt({
      keepDays: 30,
      arrivedAt: arrived,
      lastRunEndedAt: null,
      openRun: false,
    });
    expect(at).toEqual(new Date(arrived.getTime() + 30 * DAY));
  });

  it('counts from the end of the last run for a file that printed', () => {
    const ended = new Date('2026-11-10T08:00:00Z');
    const at = oneOffRemoveAt({
      keepDays: 7,
      arrivedAt: arrived,
      lastRunEndedAt: ended,
      openRun: false,
    });
    expect(at).toEqual(new Date(ended.getTime() + 7 * DAY));
  });

  it('is null while a run is open', () => {
    expect(
      oneOffRemoveAt({ keepDays: 7, arrivedAt: arrived, lastRunEndedAt: null, openRun: true }),
    ).toBeNull();
  });
});

describe('oneOffVersion', () => {
  const reading = {
    printTimeS: 8045,
    slots: [
      {
        slot: 0,
        profileName: 'Cat PLA Black',
        material: 'PLA',
        grams: 41.3,
        firstLayerBedC: 60,
        nozzleC: 215,
        density: 1.27,
        feed: 'tool' as const,
      },
      {
        slot: 1,
        profileName: 'Cat PETG Mystery',
        material: 'PETG',
        grams: null,
        firstLayerBedC: 70,
        nozzleC: null,
        feed: 'tool' as const,
      },
    ],
  };
  const filaments = [
    { id: 'black', name: ' cat pla black ', printerProfileId: 'cat-tower' },
    { id: 'black-mini', name: 'Cat PLA Black', printerProfileId: 'kitten-mini' },
  ];

  it('reads the file as a version with no parts: its time, first-layer bed and slots', () => {
    const version = oneOffVersion({ id: 'keychain', analysis: reading }, 'cat-tower', filaments);
    expect(version).toEqual({
      id: 'keychain',
      number: 0,
      createdAt: new Date(0),
      durationS: 8045,
      historyS: null,
      bedTempC: 60,
      yields: {},
      roles: [],
      hasFile: true,
      slots: [
        {
          slot: 0,
          filamentProfileId: 'black',
          grams: 41.3,
          feed: 'tool',
          nozzleC: 215,
          slicerDensity: 1.27,
        },
        { slot: 1, filamentProfileId: '', grams: 0, feed: 'tool', nozzleC: null },
      ],
    });
  });

  it('finds no filament profile without a printer profile', () => {
    const version = oneOffVersion({ id: 'keychain', analysis: reading }, null, filaments);
    expect(version.slots[0]?.filamentProfileId).toBe('');
  });
});
