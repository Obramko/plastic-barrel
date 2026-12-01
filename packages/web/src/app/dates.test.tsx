import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, TEST_NOW } from '../test/fixtures.ts';
import { renderInApp } from '../test/render.tsx';
import { dayAfter, useDates, zonedInstant } from './dates.ts';
import { useTimeZone } from './settings.ts';

const clock = new FakeClock(TEST_NOW);

function Shown() {
  const dates = useDates();
  // The zone is shown too, so a test waits for the settings rather than the browser's zone.
  return <p>{`${useTimeZone() ?? 'loading'}: ${dates.day(TEST_NOW)} ${dates.time(TEST_NOW)}`}</p>;
}

function serving(timeZone: string) {
  const settings = {
    language: 'en',
    timeZone,
    visitToleranceMin: 20,
    visitIntervalMin: 0,
    notificationGroupS: 30,
    closedMessages: 'leave',
  };
  return fakeFetch((_, path) =>
    path === '/api/settings'
      ? { status: 200, body: { farm: settings, mine: {}, effective: settings } }
      : { status: 404 },
  );
}

describe('useDates', () => {
  it('shows times in the effective time zone', async () => {
    renderInApp(<Shown />, { clock, fetch: serving('Asia/Kolkata') });
    // 23:43 UTC is 05:13 the next day in India.
    expect(await screen.findByText('Asia/Kolkata: 2026-10-27 05:13')).toBeInTheDocument();
  });

  it('falls back to the browser zone when the browser does not know the setting', async () => {
    // The server accepted the zone, but this browser's time zone data has no such name yet.
    renderInApp(<Shown />, { clock, fetch: serving('Catland/Purrville') });
    expect(await screen.findByText('Catland/Purrville: 2026-10-26 23:43')).toBeInTheDocument();
  });

  describe('with a spy on the date formats', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('checks whether the browser knows the zone once, not in every place that shows a time', async () => {
      let checks = 0;
      class Counting extends Intl.DateTimeFormat {
        constructor(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
          super(locales, options);
          if (locales === 'en' && JSON.stringify(options) === '{"timeZone":"Asia/Tokyo"}') {
            checks += 1;
          }
        }
      }
      vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(Counting as typeof Intl.DateTimeFormat);
      // A page of cat printers, each with a time of its own.
      renderInApp(
        Array.from({ length: 12 }, (_, index) => <Shown key={String(index)} />),
        { clock, fetch: serving('Asia/Tokyo') },
      );
      expect(await screen.findAllByText('Asia/Tokyo: 2026-10-27 08:43')).toHaveLength(12);
      expect(checks).toBe(1);
    });
  });
});

describe('zonedInstant', () => {
  it('finds the moment a wall-clock time comes in a zone', () => {
    expect(zonedInstant('2026-10-26', '17:00', 'UTC')).toEqual(new Date('2026-10-26T17:00:00Z'));
    expect(zonedInstant('2026-10-27', '05:13', 'Asia/Kolkata')).toEqual(TEST_NOW);
    // New York is still on summer time in late October and back on winter time in November.
    expect(zonedInstant('2026-10-26', '17:00', 'America/New_York')).toEqual(
      new Date('2026-10-26T21:00:00Z'),
    );
    expect(zonedInstant('2026-11-02', '17:00', 'America/New_York')).toEqual(
      new Date('2026-11-02T22:00:00Z'),
    );
  });

  it('counts the next day across a month end', () => {
    expect(dayAfter('2026-10-31')).toBe('2026-11-01');
  });
});
