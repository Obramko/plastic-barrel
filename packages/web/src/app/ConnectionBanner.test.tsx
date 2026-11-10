import { FakeClock } from '@plastic-barrel/core';
import { act, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateLocale } from '../i18n/i18n.ts';
import { fakeFetch } from '../test/fixtures.ts';
import { renderInApp } from '../test/render.tsx';
import { ConnectionBanner } from './ConnectionBanner.tsx';
import { LiveContext, type LiveState } from './events.ts';

/** The last message came at 13:14 UTC, which is 18:44 in Kolkata (UTC+5:30, no summer time). */
const LAST = new Date('2026-10-26T13:14:00Z');
const MINUTE = 60_000;

let clock: FakeClock;
let setLive: (state: LiveState) => void = () => {};

function Harness({ initial }: { initial: LiveState }) {
  const [live, set] = useState(initial);
  setLive = set;
  return (
    <LiveContext value={live}>
      <ConnectionBanner />
    </LiveContext>
  );
}

const settings = { language: 'en', timeZone: 'Asia/Kolkata', visitToleranceMin: 20 };

function show(initial: LiveState) {
  renderInApp(<Harness initial={initial} />, {
    clock,
    fetch: fakeFetch((_method, path) =>
      path === '/api/settings'
        ? { status: 200, body: { farm: settings, mine: {}, effective: settings } }
        : { status: 404, body: { error: 'Not found' } },
    ),
  });
}

/** Moves the app clock and the timers on together. */
function wait(ms: number) {
  act(() => {
    clock.advance(ms);
    vi.advanceTimersByTime(ms);
  });
}

/** Lets the settings load, so times come out in the user's zone. */
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe('ConnectionBanner', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    clock = new FakeClock(LAST);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('says nothing during a short drop', async () => {
    show({ status: 'live', lastMessageAt: LAST });
    await settle();
    act(() => setLive({ status: 'reconnecting', lastMessageAt: LAST }));
    wait(4000);
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => setLive({ status: 'live', lastMessageAt: clock.now() }));
    wait(5000);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says nothing while the first connection is still being made', async () => {
    show({ status: 'connecting', lastMessageAt: null });
    await settle();
    wait(30_000);
    expect(screen.queryByRole('alert')).toBeNull();
    // Each page says itself what it loads.
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says loudly when the connection stays lost, with the time of the last data', async () => {
    show({ status: 'live', lastMessageAt: LAST });
    await settle();
    act(() => setLive({ status: 'reconnecting', lastMessageAt: LAST }));
    wait(5000);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No connection to the farm. Last data at 18:44',
    );
    expect(screen.getByText('(less than a minute ago)')).toBeInTheDocument();

    wait(61 * MINUTE);
    expect(screen.getByText('(1 h 1 min ago)')).toBeInTheDocument();
    wait(64 * MINUTE);
    expect(screen.getByText('(2 h 5 min ago)')).toBeInTheDocument();
    act(() => setLive({ status: 'offline', lastMessageAt: LAST }));
    wait(175 * MINUTE);
    expect(screen.getByText('(5 h ago)')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);

    act(() => setLive({ status: 'live', lastMessageAt: clock.now() }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/ago\)$/)).toBeNull();
  });

  it('says quietly that it reconnects when the app comes back, instead of the alarm', async () => {
    // The stream went down while the phone was in a pocket, and the banner went up.
    show({ status: 'offline', lastMessageAt: LAST });
    await settle();
    wait(5000);
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    // Back on screen: a new stream is on its way.
    act(() => setLive({ status: 'connecting', lastMessageAt: LAST }));
    expect(screen.queryByRole('alert')).toBeNull();
    wait(1000);
    expect(screen.getByRole('status')).toHaveTextContent('Connecting to the farm…');
    expect(screen.queryByRole('alert')).toBeNull();

    act(() => setLive({ status: 'live', lastMessageAt: clock.now() }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows nothing when the stream is back within a second', async () => {
    show({ status: 'live', lastMessageAt: LAST });
    await settle();
    act(() => setLive({ status: 'connecting', lastMessageAt: LAST }));
    wait(900);
    act(() => setLive({ status: 'live', lastMessageAt: clock.now() }));
    wait(5000);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('raises the alarm at once when the reconnect after a return fails', async () => {
    show({ status: 'live', lastMessageAt: LAST });
    await settle();
    act(() => setLive({ status: 'connecting', lastMessageAt: LAST }));
    wait(5000);
    // The quiet line already stood for the grace a drop gets.
    act(() => setLive({ status: 'reconnecting', lastMessageAt: LAST }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No connection to the farm.');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says it without a time when no data ever came', async () => {
    show({ status: 'reconnecting', lastMessageAt: null });
    await settle();
    wait(5000);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^No connection to the farm\.$/);
  });

  it('speaks Ukrainian with its plurals', async () => {
    activateLocale('uk');
    show({ status: 'reconnecting', lastMessageAt: LAST });
    await settle();
    wait(2 * MINUTE);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Немає зв’язку з фермою. Останні дані о 18:44',
    );
    expect(screen.getByText('(2 хв тому)')).toBeInTheDocument();
    wait(59 * MINUTE);
    expect(screen.getByText('(1 год 1 хв тому)')).toBeInTheDocument();
    wait(64 * MINUTE);
    expect(screen.getByText('(2 год 5 хв тому)')).toBeInTheDocument();
    wait(175 * MINUTE);
    expect(screen.getByText('(5 год тому)')).toBeInTheDocument();
  });
});
