import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateLocale } from '../i18n/i18n.ts';
import { fakeFetch, me, printer, TEST_NOW, visitPlan, visitResponse } from '../test/fixtures.ts';
import { renderInApp } from '../test/render.tsx';
import { App } from './App.tsx';
import type { Visit } from './api.ts';
import type { BadgeLevel } from './badgeLevel.ts';
import { type IconPainter, IconPainterContext, TabBadge, tabTitle } from './TabBadge.tsx';

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const at = (offsetS: number) => new Date(TEST_NOW.getTime() + offsetS * 1000).toISOString();
const visit = (canGoS: number, shouldGoS: number | null): Visit => ({
  canGoAt: at(canGoS),
  shouldGoAt: shouldGoS === null ? null : at(shouldGoS),
  printers: [],
});

/** An icon painter that writes down what it was asked to show. */
function fakePainter() {
  const calls: { level: BadgeLevel }[] = [];
  const painter: IconPainter & { restores: number } = {
    restores: 0,
    paint: (level) => calls.push({ level }),
    restore() {
      painter.restores += 1;
    },
  };
  return { painter, calls };
}

interface Farm {
  printers?: ReturnType<typeof printer>[];
  plan?: ReturnType<typeof visitPlan>;
  settings?: Record<string, unknown>;
  visitStatus?: number;
}

function serve({ printers = [], plan = visitPlan(), settings = {}, visitStatus = 200 }: Farm = {}) {
  const effective = { ...DEFAULT_SETTINGS, ...settings };
  return fakeFetch((_method, path) => {
    if (path === '/api/settings') {
      return { status: 200, body: { farm: effective, mine: {}, effective } };
    }
    if (path === '/api/printers') return { status: 200, body: printers };
    if (path === '/api/visit') {
      return visitStatus === 200
        ? { status: 200, body: visitResponse(plan) }
        : { status: visitStatus, body: { error: 'Forbidden' } };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

let clock: FakeClock;

function show(farm: Farm = {}) {
  const { painter, calls } = fakePainter();
  const fetch = serve(farm);
  const view = renderInApp(
    <IconPainterContext value={painter}>
      <TabBadge />
    </IconPainterContext>,
    { fetch, clock },
  );
  return { painter, calls, fetch, ...view };
}

/** Moves the clock and the timers on together. */
async function pass(ms: number) {
  clock.advance(ms);
  await vi.advanceTimersByTimeAsync(ms);
}

const lastLevel = (calls: { level: BadgeLevel }[]) => calls.at(-1)?.level;

describe('tabTitle', () => {
  it('adds a word for the two urgent levels only', () => {
    const words = { timeToGo: 'Time to go', trouble: 'Trouble' };
    expect(tabTitle('quiet', words)).toBe('Plastic Barrel');
    expect(tabTitle('canGo', words)).toBe('Plastic Barrel');
    expect(tabTitle('timeToGo', words)).toBe('● Time to go · Plastic Barrel');
    expect(tabTitle('trouble', words)).toBe('▲ Trouble · Plastic Barrel');
  });
});

describe('TabBadge', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    clock = new FakeClock(TEST_NOW);
    document.title = 'Plastic Barrel';
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.documentElement.classList.remove('motion-off');
  });

  it('keeps the plain title and icon when nobody has to go', async () => {
    const { calls } = show();
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(document.title).toBe('Plastic Barrel');
    expect(calls.at(-1)).toEqual({ level: 'quiet' });
  });

  it('shows the can-go level with the plain title', async () => {
    const { calls } = show({ plan: visitPlan({ next: visit(-60, 1200) }) });
    await waitFor(() => expect(lastLevel(calls)).toBe('canGo'));
    expect(document.title).toBe('Plastic Barrel');
  });

  it('says Time to go in the title', async () => {
    const { calls } = show({ plan: visitPlan({ next: visit(-900, -300) }) });
    await waitFor(() => expect(lastLevel(calls)).toBe('timeToGo'));
    expect(document.title).toBe('● Time to go · Plastic Barrel');
  });

  it('says Пора in the Ukrainian title', async () => {
    activateLocale('uk');
    const { calls } = show({ plan: visitPlan({ next: visit(-900, -300) }) });
    await waitFor(() => expect(lastLevel(calls)).toBe('timeToGo'));
    expect(document.title).toBe('● Пора · Plastic Barrel');
  });

  it('says Trouble in the title when a printer is in error', async () => {
    const { calls } = show({ printers: [printer({ name: 'Whiskers', state: 'error' })] });
    await waitFor(() => expect(lastLevel(calls)).toBe('trouble'));
    expect(document.title).toBe('▲ Trouble · Plastic Barrel');
  });

  it('moves on to Time to go when the should-go time passes, without a new request', async () => {
    const { calls, fetch } = show({ plan: visitPlan({ next: visit(-60, 120) }) });
    await waitFor(() => expect(lastLevel(calls)).toBe('canGo'));
    await pass(130_000);
    await waitFor(() => expect(lastLevel(calls)).toBe('timeToGo'));
    expect(document.title).toBe('● Time to go · Plastic Barrel');
    expect(fetch.calls.filter((call) => call.path === '/api/visit')).toHaveLength(1);
  });

  it('paints the dot once and never repaints it on a timer, at any level', async () => {
    const levels = {
      canGo: show({ plan: visitPlan({ next: visit(-60, 1200) }) }),
      timeToGo: show({ plan: visitPlan({ next: visit(-900, -300) }) }),
      trouble: show({ printers: [printer({ state: 'error' })] }),
    };
    for (const [level, { calls }] of Object.entries(levels)) {
      await waitFor(() => expect(lastLevel(calls)).toBe(level));
    }
    const painted = Object.values(levels).map(({ calls }) => calls.length);
    await pass(5000);
    expect(Object.values(levels).map(({ calls }) => calls.length)).toEqual(painted);
  });

  it('leaves the plain title and icon when the visit cannot be loaded', async () => {
    const { calls, fetch } = show({ visitStatus: 403 });
    await waitFor(() => expect(fetch.calls.some((call) => call.path === '/api/visit')).toBe(true));
    await pass(1000);
    expect(document.title).toBe('Plastic Barrel');
    expect(calls.every((call) => call.level === 'quiet')).toBe(true);
  });

  it('shows nothing when the setting is off', async () => {
    const { calls, painter } = show({
      plan: visitPlan({ next: visit(-900, -300) }),
      settings: { tabBadge: 'off' },
    });
    await waitFor(() => expect(painter.restores).toBeGreaterThan(0));
    await pass(2000);
    expect(document.title).toBe('Plastic Barrel');
    expect(calls).toEqual([]);
  });

  it('puts the original icon and title back when it goes away', async () => {
    const { calls, painter, unmount } = show({
      plan: visitPlan({ next: visit(-900, -300) }),
    });
    await waitFor(() => expect(lastLevel(calls)).toBe('timeToGo'));
    const restores = painter.restores;
    unmount();
    expect(document.title).toBe('Plastic Barrel');
    expect(painter.restores).toBeGreaterThan(restores);
  });
});

describe('the signed-in shell', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function renderApp(permissions: string[]) {
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me({ permissions }) };
      if (path === '/api/settings') {
        const settings = { ...DEFAULT_SETTINGS };
        return { status: 200, body: { farm: settings, mine: {}, effective: settings } };
      }
      if (path === '/api/printers') return { status: 200, body: [] };
      if (path === '/api/visit') return { status: 200, body: visitResponse() };
      if (path === '/api/places' || path === '/api/notifications') {
        return { status: 200, body: [] };
      }
      return { status: 404, body: { error: 'Not found' } };
    });
    render(
      <App fetch={fetch} history={createMemoryHistory({ initialEntries: ['/notifications'] })} />,
    );
    return fetch;
  }

  it('follows the visit on every page for someone with printers.view', async () => {
    const fetch = renderApp(['notifications.view', 'printers.view']);
    await screen.findByRole('heading', { name: 'Notifications' });
    await waitFor(() => expect(fetch.calls.some((call) => call.path === '/api/visit')).toBe(true));
  });

  it('asks for nothing without printers.view', async () => {
    const fetch = renderApp(['notifications.view']);
    await screen.findByRole('heading', { name: 'Notifications' });
    expect(fetch.calls.some((call) => call.path === '/api/visit')).toBe(false);
    expect(fetch.calls.some((call) => call.path === '/api/printers')).toBe(false);
  });
});
