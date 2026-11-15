import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../app/App.tsx';
import { fakeFetch, me, TEST_NOW } from '../../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
afterEach(() => vi.unstubAllGlobals());

const ago = (ms: number) => new Date(TEST_NOW.getTime() - ms).toISOString();

const HEALTH = {
  readAt: TEST_NOW.toISOString(),
  server: {
    version: '0.0.0',
    commit: '3f1da0ab',
    node: 'v24.11.0',
    startedAt: ago(26 * 3_600_000),
    uptimeS: 26 * 3600,
    memory: { rssBytes: 210_000_000, heapUsedBytes: 90_000_000, heapTotalBytes: 120_000_000 },
    loopDelay: { p50Ms: 10.2, p99Ms: 21.5, maxMs: 48 },
  },
  storage: {
    database: {
      bytes: 812_000_000,
      tables: [
        { name: 'printer_log', bytes: 400_000_000 },
        { name: 'stored_file_chunks', bytes: 200_000_000 },
      ],
    },
    files: { backends: [{ backend: 'disk', files: 120, bytes: 6_200_000_000 }], unused: 3 },
    volume: { totalBytes: 100_000_000_000, freeBytes: 41_000_000_000 },
  },
  printers: [
    {
      id: 'p-mittens',
      name: 'Mittens',
      connection: 'online',
      eventsLastMinute: 58,
      eventsPerMinute: 61.4,
      lastEventAt: ago(1000),
      waitP95Ms: 2,
      waitMaxMs: 14,
      tookMaxMs: 9,
      queued: 0,
    },
    {
      id: 'p-tiger',
      name: 'Tiger',
      connection: 'unreachable',
      eventsLastMinute: 0,
      eventsPerMinute: 0,
      lastEventAt: null,
      waitP95Ms: null,
      waitMaxMs: null,
      tookMaxMs: null,
      queued: 0,
    },
  ],
  queues: {
    scheduler: {
      mode: 'shadow',
      waiting: 0,
      lastRun: { at: ago(30_000), tookMs: 84, events: ['plate_cleared'], failed: false },
      runsLastHour: 31,
      failedLastHour: 1,
    },
    dispatchJobs: { running: 0 },
    notifications: { open: 4, raisedLastHour: 2 },
    eventStreams: { clients: 3, tokens: 1 },
    uploadSessions: { open: 1, receiving: 1, bytes: 8_000_000 },
  },
};

const ALL = [
  'printer-link',
  'printer-state',
  'scheduler',
  'notifications',
  'uploads',
  'lights',
  'requests',
];

function serve(permissions: string[]) {
  let categories: string[] = ['scheduler'];
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me')
      return { status: 200, body: me({ roles: ['admin'], permissions }) };
    if (path === '/api/settings') {
      return {
        status: 200,
        body: { farm: DEFAULT_SETTINGS, mine: {}, effective: DEFAULT_SETTINGS },
      };
    }
    if (path === '/api/system/health') return { status: 200, body: HEALTH };
    if (path === '/api/system/logs') {
      if (method === 'PUT') categories = (body as { categories: string[] }).categories;
      return {
        status: 200,
        body: {
          categories,
          available: ALL,
          entries: 1234,
          bytes: 2_100_000,
          limits: { entries: 20_000, bytes: 16 * 1024 * 1024 },
        },
      };
    }
    if (
      path.startsWith('/api/locations') ||
      path.startsWith('/api/places') ||
      path === '/api/printers'
    ) {
      return { status: 200, body: [] };
    }
    return { status: 404 };
  });
}

const open = (fetch: typeof globalThis.fetch, at = '/settings?tab=system') =>
  render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [at] })} />,
  );

describe('Farm settings → System', () => {
  it('lists Health and Debug logs on the left for an admin', async () => {
    open(serve(['settings.manage', 'system.view', 'logs.manage']));
    // The tab loads its code when opened.
    await screen.findByRole('heading', { name: 'Server' }, { timeout: 5000 });
    const nav = await screen.findByRole('navigation', { name: 'Parts of the system tab' });
    expect(within(nav).getByRole('button', { name: 'Health' })).toBeVisible();
    expect(within(nav).getByRole('button', { name: 'Debug logs' })).toBeVisible();
  });

  it('shows the health of the manager: server, storage, printers and queues', async () => {
    open(serve(['system.view']));
    expect(await screen.findByRole('heading', { name: 'Server' }, { timeout: 5000 })).toBeVisible();
    expect(screen.getByText(/0\.0\.0 · 3f1da0ab/)).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Storage' })).toBeVisible();
    expect(screen.getByText('812 MB')).toBeVisible();
    expect(screen.getByText(/41 GB free of 100 GB/)).toBeVisible();
    const printers = screen.getByRole('region', { name: 'Printer events' });
    expect(within(printers).getByText('Mittens')).toBeVisible();
    expect(within(printers).getByText(/58 in the last minute/)).toBeVisible();
    expect(within(printers).getByText(/No events in the last 15 minutes/)).toBeVisible();
    const queues = screen.getByRole('region', { name: 'Queues and delays' });
    expect(within(queues).getByText(/31 runs in the last hour, 1 failed/)).toBeVisible();
    // Someone who only sees health has no debug logs section.
    expect(screen.queryByRole('navigation', { name: 'Parts of the system tab' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'General' })).toBeNull();
  });

  it('switches a debug category at once and exports with names hidden unless asked', async () => {
    const user = userEvent.setup();
    const fetch = serve(['logs.manage']);
    open(fetch);
    const printerLink = await screen.findByRole(
      'checkbox',
      { name: /Printer connection/ },
      { timeout: 5000 },
    );
    expect(screen.getByRole('checkbox', { name: /Scheduler/ })).toBeChecked();
    await user.click(printerLink);
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/system/logs',
        body: { categories: ['printer-link', 'scheduler'] },
      }),
    );
    expect(screen.getByText(/1,234 entries/)).toBeVisible();
    const download = screen.getByRole('link', { name: 'Export the log' });
    expect(download).toHaveAttribute('href', '/api/system/logs/export?people=hidden');
    await user.click(screen.getByRole('checkbox', { name: /Keep printer and user names/ }));
    expect(download).toHaveAttribute('href', '/api/system/logs/export?people=shown');
  });

  it('a link to the System tab opens General for someone without its permissions', async () => {
    open(serve(['settings.manage']));
    expect(await screen.findByRole('tab', { name: 'General' })).toBeVisible();
    expect(screen.queryByRole('tab', { name: 'System' })).toBeNull();
  });
});
