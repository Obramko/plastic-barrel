import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fakeFetch, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { useTimeText } from './time.ts';

const clock = new FakeClock(TEST_NOW);

function EndTime() {
  const time = useTimeText();
  const at = new Date(TEST_NOW.getTime() + 9 * 60 * 1000);
  return <p>Ends {time.clock(at, TEST_NOW)}</p>;
}

function withZone(timeZone: string) {
  const settings = { language: 'en', timeZone, visitToleranceMin: 20, visitIntervalMin: 0 };
  return fakeFetch((_method, path) =>
    path === '/api/settings'
      ? {
          status: 200,
          body: { farm: { ...settings, notificationGroupS: 30 }, mine: {}, effective: settings },
        }
      : { status: 404 },
  );
}

describe('times', () => {
  it('shows a clock time in my effective time zone, not the browser’s', async () => {
    // The tests run in UTC; 23:52 UTC is 05:22 the next morning in Kolkata.
    renderInApp(<EndTime />, { clock, fetch: withZone('Asia/Kolkata') });
    expect(await screen.findByText('Ends 05:22')).toBeInTheDocument();
  });
});
