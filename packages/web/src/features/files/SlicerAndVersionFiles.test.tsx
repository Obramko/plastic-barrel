import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import {
  fakeFetch,
  me,
  PRODUCTION_VIEWS,
  printerModel,
  printerProfile,
  TEST_NOW,
} from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const admin = me({
  username: 'whiskers',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'printers.manage', 'files.upload'],
});
const manager = me({
  username: 'mittens',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'printers.manage'],
});
/** Sends files from a slicer but does not manage printers. */
const sender = me({
  username: 'ginger',
  permissions: ['printers.view', ...PRODUCTION_VIEWS, 'files.upload'],
});
const viewer = me({ username: 'socks', permissions: ['printers.view', ...PRODUCTION_VIEWS] });

const TOWER = printerProfile({ id: '00000000-0000-4000-8000-0000000000e1', name: 'Cat Tower 0.4' });
const MINI = printerProfile({
  id: '00000000-0000-4000-8000-0000000000e2',
  name: 'Kitten Mini 0.6',
});
const ENDPOINT = '00000000-0000-4000-8000-00000000ee01';
const KEY = 'kG3pXl0aQ9w2sZr5mN8vB1cD4eF7hJ6uYtRiOpLkMnA';

function serveModels(user: Me) {
  const withKeys = user.permissions.includes('files.upload');
  const profiles = [
    {
      ...TOWER,
      ...(withKeys
        ? { slicerEndpoint: { id: ENDPOINT, lastFileAt: '2026-10-26T02:50:00.000Z' } }
        : {}),
    },
    { ...MINI, ...(withKeys ? { slicerEndpoint: null } : {}) },
  ];
  const endpoint = (segment: string) => ({
    id: ENDPOINT,
    printerProfileId: TOWER.id,
    segment,
    address: `/slicer/${segment}/`,
    createdAt: '2026-10-20T10:00:00.000Z',
    replacedAt: null,
    lastFileAt: null,
  });
  return fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/settings') {
      const values = { language: 'en', timeZone: 'UTC' };
      return { status: 200, body: { farm: values, mine: {}, effective: values } };
    }
    if (['/api/notifications', '/api/printers', '/api/places'].includes(path)) {
      return { status: 200, body: [] };
    }
    if (path === '/api/printer-models') return { status: 200, body: [printerModel()] };
    if (path === '/api/printer-profiles') return { status: 200, body: profiles };
    if (path === '/api/slicer-endpoints' && method === 'GET') {
      return { status: 200, body: [endpoint('Xy3kP0qWm8sT1aB2')] };
    }
    if (path === '/api/slicer-endpoints' && method === 'POST') {
      return {
        status: 201,
        body: {
          endpoint: { ...endpoint('Mn5bVc7xZa9sDf1g'), printerProfileId: MINI.id },
          key: KEY,
        },
      };
    }
    if (path === `/api/slicer-endpoints/${ENDPOINT}/key`) {
      return { status: 200, body: { endpoint: endpoint('Xy3kP0qWm8sT1aB2'), key: KEY } };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderAt(path: string, fetch: typeof globalThis.fetch) {
  return render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [path] })} />,
  );
}

describe('slicer addresses on printer profiles', () => {
  beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
  afterEach(() => vi.unstubAllGlobals());

  it('a profile row says when the last file came', async () => {
    renderAt('/printer-models', serveModels(admin));
    expect(await screen.findByText(/Slicer address set up\. Last file/)).toBeVisible();
    expect(screen.getByText('No slicer address yet.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Show the address' })).toBeVisible();
  });

  it('creating an endpoint shows the address and the key once with a copy button', async () => {
    const user = userEvent.setup();
    const fetch = serveModels(admin);
    renderAt('/printer-models', fetch);
    await user.click(await screen.findByRole('button', { name: 'Set up a slicer address' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Slicer address for Kitten Mini 0.6',
    });
    expect(within(dialog).getByRole('textbox', { name: 'Address' })).toHaveValue(
      `${location.origin}/slicer/Mn5bVc7xZa9sDf1g/`,
    );
    expect(within(dialog).getByRole('textbox', { name: 'API key' })).toHaveValue(KEY);
    expect(within(dialog).getAllByRole('button', { name: 'Copy' })).toHaveLength(3);
    expect(within(dialog).getByText(/The key is shown only now/)).toBeVisible();
    const settings = within(dialog).getByRole('textbox', { name: 'Settings for the plugin' });
    expect(JSON.parse((settings as HTMLTextAreaElement).value)).toEqual({
      address: `${location.origin}/slicer/Mn5bVc7xZa9sDf1g/`,
      apiKey: KEY,
    });
    const created = fetch.calls.find(
      (call) => call.method === 'POST' && call.path === '/api/slicer-endpoints',
    );
    expect(created?.body).toEqual({ printerProfileId: MINI.id });
  });

  it('showing the address offers plugin settings without the key and says where it goes', async () => {
    const user = userEvent.setup();
    renderAt('/printer-models', serveModels(admin));
    await user.click(await screen.findByRole('button', { name: 'Show the address' }));
    const dialog = await screen.findByRole('dialog', { name: 'Slicer address for Cat Tower 0.4' });
    const settings = within(dialog).getByRole('textbox', { name: 'Settings for the plugin' });
    expect(JSON.parse((settings as HTMLTextAreaElement).value)).toEqual({
      address: `${location.origin}/slicer/Xy3kP0qWm8sT1aB2/`,
      apiKey: '',
    });
    expect(within(dialog).getByText(/The key is not in these settings/)).toBeVisible();
  });

  it('replacing asks first and shows the new key', async () => {
    const user = userEvent.setup();
    const fetch = serveModels(admin);
    renderAt('/printer-models', fetch);
    await user.click(await screen.findByRole('button', { name: 'Replace the key…' }));
    const ask = await screen.findByRole('dialog', { name: 'Replace the key for Cat Tower 0.4?' });
    expect(fetch.calls.some((call) => call.path.endsWith('/key'))).toBe(false);
    await user.click(within(ask).getByRole('button', { name: 'Replace the key' }));
    const shown = await screen.findByRole('dialog', { name: 'Slicer address for Cat Tower 0.4' });
    expect(within(shown).getByRole('textbox', { name: 'API key' })).toHaveValue(KEY);
  });

  it('someone who may not upload files sees no slicer address', async () => {
    renderAt('/printer-models', serveModels(manager));
    expect(await screen.findByText('Cat Tower 0.4')).toBeVisible();
    expect(screen.queryByText('No slicer address yet.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Set up a slicer address' })).toBeNull();
  });

  it('someone who sends files but does not manage printers sees the page read-only', async () => {
    renderAt('/printer-models', serveModels(sender));
    expect(await screen.findByText('Cat Tower 0.4')).toBeVisible();
    expect(screen.getAllByRole('link', { name: 'Printer models' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Set up a slicer address' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Show the address' })).toBeVisible();
    for (const name of [/^Change /, /^Delete /, 'Add profile', 'Add model', 'Upload a picture']) {
      expect(screen.queryByRole('button', { name }), String(name)).toBeNull();
    }
    expect(
      screen.queryByRole('link', { name: 'Update the printer database from Orca Slicer' }),
    ).toBeNull();
  });

  it('someone who only views printers gets no Printer models in the menu', async () => {
    renderAt('/printer-models', serveModels(viewer));
    expect(
      await screen.findByText(
        'Printer models need the printers.manage or files.upload permission.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Printer models' })).toBeNull();
  });
});

const PLATE = '00000000-0000-4000-8000-00000000c002';
const VERSION = '00000000-0000-4000-8000-0000000f0003';
const OLDER = '00000000-0000-4000-8000-0000000f0002';
const HANDLE = '00000000-0000-4000-8000-00000000a001';

function servePlate() {
  const version = {
    id: VERSION,
    number: 3,
    createdAt: '2026-10-20T10:00:00Z',
    durationS: 7800,
    bedTempC: 60,
    yields: { [HANDLE]: 4 },
    slots: [{ slot: 0, filamentProfileId: 'f1', grams: 41, feed: 'tool' }],
    roles: [],
    hasFile: true,
    unmapped: [],
    pauseChanges: [],
    filesDeletedAt: null,
    sentByName: 'ginger',
  };
  return fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: viewer };
    if (path === '/api/settings') {
      const values = { language: 'en', timeZone: 'UTC', stockFeature: 'on' };
      return { status: 200, body: { farm: values, mine: {}, effective: values } };
    }
    if (
      ['/api/notifications', '/api/printers', '/api/places', '/api/filament-profiles'].includes(
        path,
      )
    ) {
      return { status: 200, body: [] };
    }
    if (path === '/api/parts') {
      return {
        status: 200,
        body: [{ id: HANDLE, name: 'Wand handle', archived: false, imageId: null, roles: [] }],
      };
    }
    if (path === '/api/printer-profiles') return { status: 200, body: [TOWER] };
    const plate = {
      id: PLATE,
      name: 'Wand handles x4',
      printerProfileId: TOWER.id,
      requiredTags: [],
      archived: false,
      versions: [{ ...version, id: OLDER, number: 2, hasFile: false, sentByName: null }, version],
    };
    if (path === '/api/plates') return { status: 200, body: [plate] };
    if (path === `/api/plates/${PLATE}`) return { status: 200, body: plate };
    if (path === `/api/plate-versions/${VERSION}/files`) {
      return {
        status: 200,
        body: {
          original: { sizeBytes: 12_400_000, url: `/api/plate-versions/${VERSION}/files/original` },
          marked: { sizeBytes: 12_400_070, url: `/api/plate-versions/${VERSION}/files/marked` },
          thumbnail: { sizeBytes: 9_000, url: `/api/plate-versions/${VERSION}/files/thumbnail` },
          printerPath: 'farm/Cat Café/Wand handles x4 v3.gcode',
          origin: {
            source: 'slicer',
            slicer: 'OrcaSlicer',
            fileName: 'Wand handles x4.gcode',
            sentThrough: 'Cat Tower 0.4',
            receivedAt: '2026-10-25T14:02:00.000Z',
            linkedBy: 'whiskers',
          },
        },
      };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

describe('a version’s files on the plate page', () => {
  beforeEach(() => vi.stubGlobal('WebSocket', SilentSocket));
  afterEach(() => vi.unstubAllGlobals());

  it('the plate page shows the version’s thumbnail and both downloads', async () => {
    renderAt(`/plates/${PLATE}`, servePlate());
    const card = await screen.findByRole('region', { name: 'Version 3' });
    expect(
      await within(card).findByRole('img', { name: 'Wand handles x4, version 3' }),
    ).toHaveAttribute('src', `/api/plate-versions/${VERSION}/files/thumbnail`);
    await waitFor(() =>
      expect(within(card).getByRole('link', { name: /Original 12\.4 MB/ })).toHaveAttribute(
        'href',
        `/api/plate-versions/${VERSION}/files/original`,
      ),
    );
    expect(within(card).getByRole('link', { name: /For printers 12\.4 MB/ })).toHaveAttribute(
      'href',
      `/api/plate-versions/${VERSION}/files/marked`,
    );
    expect(within(card).getByText('farm/Cat Café/Wand handles x4 v3.gcode')).toBeVisible();
    expect(within(card).getByText(/OrcaSlicer, through the Cat Tower 0\.4 address/)).toBeVisible();
    expect(within(card).getByText('whiskers')).toBeVisible();
  });

  it('the versions table says who sent each version’s file', async () => {
    renderAt(`/plates/${PLATE}`, servePlate());
    const table = await screen.findByRole('table', { name: 'Versions' });
    expect(within(table).getByRole('columnheader', { name: 'Sent by' })).toBeInTheDocument();
    const [newest, older] = within(table).getAllByRole('row').slice(1);
    expect(within(newest as HTMLElement).getByText('ginger')).toBeVisible();
    expect(within(older as HTMLElement).getByText('—')).toBeVisible();
  });
});
