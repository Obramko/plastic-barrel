import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { FARM_LOCATION, fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PartDetail } from '../production/PartDetail.tsx';
import { PlateDetail } from '../production/PlateDetail.tsx';
import type { Queue } from './queries.ts';

const HANDLE = '00000000-0000-4000-8000-0000000000a1';
const TABBY = '00000000-0000-4000-8000-00000000ffff';
const KITTEN = '00000000-0000-4000-8000-00000000fffe';
const WHISKERS = '00000000-0000-4000-8000-00000000aaaa';
const MITTENS = '00000000-0000-4000-8000-00000000bbbb';
const LUNA = '00000000-0000-4000-8000-00000000dddd';
const X10 = '00000000-0000-4000-8000-00000000d010';
const X6 = '00000000-0000-4000-8000-00000000d006';
const X8 = '00000000-0000-4000-8000-00000000d008';

function plate(id: string, name: string, gives: number, profileId: string, hours: number) {
  return {
    id,
    name,
    printerProfileId: profileId,
    requiredTags: [],
    service: false,
    archived: false,
    lastPrintedAt: null,
    currentVersionId: `${id}-v1`,
    versions: [
      {
        id: `${id}-v1`,
        number: 1,
        createdAt: TEST_NOW.toISOString(),
        durationS: hours * 3600,
        historyS: null,
        bedTempC: 60,
        yields: { [HANDLE]: gives },
        slots: [],
        roles: [],
        hasFile: true,
        filesDeletedAt: null,
        sentByName: null,
        thumbnailUrl: null,
        pauseChanges: [],
        unmapped: [],
      },
    ],
  };
}

const PLATES = [
  plate(X10, 'Wand handles x10', 10, TABBY, 4),
  plate(X6, 'Wand handles x6', 6, TABBY, 2),
  plate(X8, 'Wand handles x8', 8, KITTEN, 3),
];

const PRINTERS = [
  { id: WHISKERS, name: 'Whiskers', profileId: TABBY },
  { id: MITTENS, name: 'Mittens', profileId: TABBY },
  { id: LUNA, name: 'Luna', profileId: KITTEN },
];

function queue(id: string, preset: Queue['preset'], owner: Queue['owner'], position = 0): Queue {
  return {
    id,
    owner,
    preset,
    name: null,
    position,
    conditions: {
      type: 'group',
      op: 'and',
      not: false,
      children:
        preset === 'day' || preset === 'night'
          ? [{ type: preset === 'day' ? 'here' : 'away', not: false }]
          : [],
    },
    colour: 'series-1',
    teams: [],
    schedulerId: 'player',
    rows: [],
    end: null,
  };
}

const AT_FARM = { kind: 'location' as const, id: FARM_LOCATION.id };
const LOCATION_QUEUES = [
  queue('loc-manual', 'manual', AT_FARM, 0),
  queue('loc-day', 'day', AT_FARM, 1),
  queue('loc-night', 'night', AT_FARM, 2),
];
const manualOf = (printerId: string) =>
  queue(`manual-${printerId}`, 'manual', { kind: 'printer', id: printerId });

interface Seen {
  rows: Array<{ queueId: string; body: unknown }>;
  previews: Array<{ queueId: string; body: unknown }>;
}

function serve(permissions: string[], seen: Seen) {
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions }) };
    if (path === '/api/parts') {
      return {
        status: 200,
        body: [
          {
            id: HANDLE,
            name: 'Wand handle',
            archived: false,
            imageId: null,
            roles: [{ id: 'r-handle', name: '', position: 0 }],
            mergedNames: [],
          },
        ],
      };
    }
    if (path === '/api/products' || path === '/api/orders') return { status: 200, body: [] };
    if (path === '/api/plates') return { status: 200, body: PLATES };
    if (path === '/api/printer-profiles') {
      return {
        status: 200,
        body: [
          { id: TABBY, name: 'Tabby 250' },
          { id: KITTEN, name: 'Kitten 180' },
        ],
      };
    }
    const platePrinters = path.match(/^\/api\/plates\/([^/]+)\/printers$/);
    if (platePrinters !== null) {
      const own = PLATES.find((entry) => entry.id === platePrinters[1])?.printerProfileId;
      return {
        status: 200,
        body: {
          versionId: `${platePrinters[1]}-v1`,
          printers: PRINTERS.map((entry) => ({
            id: entry.id,
            name: entry.name,
            refusals: entry.profileId === own ? [] : ['other_profile'],
            hurdles: [],
            bedOverrun: null,
            onPrinter: false,
          })),
        },
      };
    }
    if (path === '/api/printers') {
      return {
        status: 200,
        body: PRINTERS.map((entry) =>
          printer({
            id: entry.id,
            name: entry.name,
            profileId: entry.profileId,
            state: entry.id === LUNA ? 'printing' : 'idle',
          }),
        ),
      };
    }
    if (path === `/api/locations/${FARM_LOCATION.id}/queues`) {
      return { status: 200, body: LOCATION_QUEUES };
    }
    const printerQueues = path.match(/^\/api\/printers\/([^/]+)\/queues$/);
    if (printerQueues !== null) {
      const id = printerQueues[1] ?? '';
      return {
        status: 200,
        body: {
          locationId: FARM_LOCATION.id,
          ownOnly: false,
          own: [manualOf(id)],
          location: LOCATION_QUEUES,
        },
      };
    }
    const preview = path.match(/^\/api\/queues\/([^/]+)\/rows\/preview$/);
    if (method === 'POST' && preview !== null) {
      seen.previews.push({ queueId: preview[1] ?? '', body });
      return {
        status: 200,
        body: { plates: 1, printS: 4 * 3600, startsAt: null, endsAt: null },
      };
    }
    const rows = path.match(/^\/api\/queues\/([^/]+)\/rows$/);
    if (method === 'POST' && rows !== null) {
      seen.rows.push({ queueId: rows[1] ?? '', body });
      return { status: 201, body: {} };
    }
    return { status: 404, body: { error: 'none', code: 'not_found' } };
  });
}

const clock = () => new FakeClock(TEST_NOW);
const OPERATOR = ['plates.view', 'printers.view', 'prints.start', 'queues.rows', 'queues.view'];
const STARTER = ['plates.view', 'printers.view', 'prints.start'];

async function openQueueMode(permissions: string[], seen: Seen) {
  const user = userEvent.setup();
  renderInApp(<PartDetail partId={HANDLE} />, { fetch: serve(permissions, seen), clock: clock() });
  await user.click(await screen.findByRole('button', { name: 'Print' }));
  const dialog = await screen.findByRole('dialog', { name: 'Print Wand handle' });
  await user.click(within(dialog).getByRole('radio', { name: 'Into a queue' }));
  return { user, dialog };
}

const fresh = (): Seen => ({ rows: [], previews: [] });

describe('putting a part into a queue from the print dialog', () => {
  it('the dialog opens on Start now', async () => {
    const user = userEvent.setup();
    renderInApp(<PartDetail partId={HANDLE} />, {
      fetch: serve(OPERATOR, fresh()),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: 'Print' }));
    const dialog = await screen.findByRole('dialog', { name: 'Print Wand handle' });
    expect(within(dialog).getByRole('radio', { name: 'Start now' })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: 'Into a queue' })).not.toBeChecked();
  });

  it('ticks the plates of each profile and puts them into Day as one row', async () => {
    const seen = fresh();
    const { user, dialog } = await openQueueMode(OPERATOR, seen);
    const tabby = await within(dialog).findByRole('group', { name: 'Tabby 250' });
    expect(within(tabby).getByRole('checkbox', { name: /Wand handles x10/ })).toBeChecked();
    expect(within(tabby).getByRole('checkbox', { name: /Wand handles x6/ })).not.toBeChecked();
    const kitten = within(dialog).getByRole('group', { name: 'Kitten 180' });
    expect(within(kitten).getByRole('checkbox', { name: /Wand handles x8/ })).toBeChecked();
    await user.click(within(tabby).getByRole('checkbox', { name: /Wand handles x6/ }));

    expect(await within(dialog).findByRole('button', { name: /Queue/ })).toHaveTextContent('Day');
    const count = within(dialog).getByRole('textbox', { name: 'How many: Wand handle' });
    await user.clear(count);
    await user.type(count, '40');
    await user.tab();
    expect(within(dialog).getByText(/4 × «Wand handles x10»/)).toBeDefined();

    await waitFor(() => expect(seen.previews.at(-1)?.queueId).toBe('loc-day'));
    await user.click(within(dialog).getByRole('button', { name: 'Put into queue' }));
    await waitFor(() => expect(seen.rows).toHaveLength(1));
    expect(seen.rows[0]).toEqual({
      queueId: 'loc-day',
      body: {
        plateIds: [X10, X8, X6],
        targets: { [HANDLE]: 40 },
        rules: {},
        group: { newAt: 1 },
      },
    });
  });

  it('puts a row into the Manual queue of each ticked printer, the count split between them', async () => {
    const seen = fresh();
    const { user, dialog } = await openQueueMode(OPERATOR, seen);
    await user.click(await within(dialog).findByRole('button', { name: /Queue/ }));
    await user.click(await screen.findByRole('option', { name: 'Manual queues of printers' }));
    const tabby = within(dialog).getByRole('group', { name: 'Tabby 250' });
    await user.click(await within(tabby).findByRole('checkbox', { name: /Whiskers/ }));
    const kitten = within(dialog).getByRole('group', { name: 'Kitten 180' });
    expect(within(kitten).getByRole('checkbox', { name: /Luna/ })).toHaveAccessibleName(/Printing/);
    await user.click(within(kitten).getByRole('checkbox', { name: /Luna/ }));
    const count = within(dialog).getByRole('textbox', {
      name: 'How many, all together: Wand handle',
    });
    await user.clear(count);
    await user.type(count, '21');
    await user.tab();

    await user.click(within(dialog).getByRole('button', { name: 'Put on 2 printers' }));
    await waitFor(() => expect(seen.rows).toHaveLength(2));
    expect(seen.rows).toEqual([
      {
        queueId: `manual-${WHISKERS}`,
        body: { plateIds: [X10], targets: { [HANDLE]: 11 }, rules: {}, group: { newAt: 1 } },
      },
      {
        queueId: `manual-${LUNA}`,
        body: { plateIds: [X8], targets: { [HANDLE]: 10 }, rules: {}, group: { newAt: 1 } },
      },
    ]);
  });

  it('someone who may only start prints gets the printers’ queues, not the location’s', async () => {
    const { user, dialog } = await openQueueMode(STARTER, fresh());
    const field = await within(dialog).findByRole('button', { name: /Queue/ });
    expect(field).toHaveTextContent('Manual queues of printers');
    await user.click(field);
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).not.toContain('Day');
  });

  it('on a plate’s page the plate is fixed', async () => {
    const user = userEvent.setup();
    renderInApp(<PlateDetail plateId={X10} />, {
      fetch: serve(OPERATOR, fresh()),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: 'Print' }));
    const dialog = await screen.findByRole('dialog', { name: 'Print Wand handles x10' });
    await user.click(within(dialog).getByRole('radio', { name: 'Into a queue' }));
    expect(await within(dialog).findByRole('button', { name: /Queue/ })).toBeDefined();
    expect(within(dialog).queryByRole('checkbox', { name: /Wand handles x10/ })).toBeNull();
    expect(within(dialog).getByText('Wand handles x10')).toBeDefined();
  });
});
