import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { Order } from '../production/queries.ts';
import { useQueueCatalog } from './catalog.ts';
import { PutIntoQueueDialog } from './PutIntoQueueDialog.tsx';
import type { Queue, QueueRow } from './queries.ts';

const CAT_ROOM = '00000000-0000-4000-8000-0000000000c1';
const HANDLE = '00000000-0000-4000-8000-0000000000e1';
const TABBY = '00000000-0000-4000-8000-00000000ffff';
const X10 = '00000000-0000-4000-8000-00000000d010';

const WANDS = {
  id: 'wands',
  name: 'Cat wands',
  deadline: null,
  dates: [],
  customerId: null,
  target: { kind: 'part', partId: HANDLE, count: 40 },
  state: 'active',
  parts: [],
  createdAt: '2026-11-20T10:00:00.000Z',
  needs: [{ partId: HANDLE, required: 40, margin: 0, made: 22, printing: 4, left: 14 }],
  demand: {},
} as unknown as Order;

const PLATE = {
  id: X10,
  name: 'Wand handles x10',
  printerProfileId: TABBY,
  requiredTags: [],
  service: false,
  archived: false,
  lastPrintedAt: null,
  currentVersionId: `${X10}-v1`,
  versions: [
    {
      id: `${X10}-v1`,
      number: 1,
      createdAt: TEST_NOW.toISOString(),
      durationS: 4 * 3600,
      historyS: null,
      bedTempC: 60,
      yields: { [HANDLE]: 10 },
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

function queue(id: string, preset: Queue['preset'], position: number, rows: QueueRow[]): Queue {
  return {
    id,
    owner: { kind: 'location', id: CAT_ROOM },
    preset,
    name: null,
    position,
    conditions: { type: 'group', op: 'and', not: false, children: [] },
    colour: 'series-1',
    teams: [],
    schedulerId: 'player',
    rows,
    end: null,
  };
}

const IN_DAY: QueueRow = {
  id: 'day-wands',
  queueId: 'day',
  orderId: 'wands',
  group: 1,
  position: 0,
  plateIds: [X10],
  targets: { [HANDLE]: null },
  rules: {},
  progress: { [HANDLE]: { target: null, made: 16, printing: 4, left: 14 } },
  done: false,
};

function serve(posted: unknown[]) {
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: me({ permissions: ['queues.rows'] }) };
    if (path === '/api/parts') {
      return {
        status: 200,
        body: [{ id: HANDLE, name: 'Wand handle', archived: false, imageId: null, roles: [] }],
      };
    }
    if (path === '/api/orders') return { status: 200, body: [WANDS] };
    if (path === '/api/products') return { status: 200, body: [] };
    if (path === '/api/plates') return { status: 200, body: [PLATE] };
    if (path === '/api/printer-profiles') {
      return { status: 200, body: [{ id: TABBY, name: 'Tabby 250' }] };
    }
    if (path === '/api/locations') {
      return {
        status: 200,
        body: [
          {
            id: CAT_ROOM,
            name: 'Cat room',
            timeZone: null,
            isDefault: true,
            sort: 0,
            lastVisitAt: null,
            powerSourceId: null,
          },
        ],
      };
    }
    if (path === `/api/locations/${CAT_ROOM}/queues`) {
      return {
        status: 200,
        body: [queue('day', 'day', 1, [IN_DAY]), queue('night', 'night', 2, [])],
      };
    }
    if (path === '/api/orders/wands/queue/preview') {
      return { status: 200, body: { plates: 2, printS: 8 * 3600, startsAt: null, endsAt: null } };
    }
    if (path === '/api/orders/wands/queue' && method === 'POST') {
      posted.push(body);
      return { status: 201, body: [] };
    }
    return { status: 404, body: { error: 'none', code: 'not_found' } };
  });
}

function Harness() {
  const catalog = useQueueCatalog();
  if (catalog.loading || catalog.orders.length === 0) return null;
  return <PutIntoQueueDialog order={WANDS} catalog={catalog} onClose={() => {}} />;
}

describe('putting an order into a queue (shared order counter 6.2)', () => {
  it('says a part is already in Day, and into Night leaves the cap empty', async () => {
    const user = userEvent.setup();
    const posted: unknown[] = [];
    renderInApp(<Harness />, { clock: new FakeClock(TEST_NOW), fetch: serve(posted) });
    const dialog = await screen.findByRole('dialog', { name: 'Put into queue' });
    expect(await within(dialog).findByText('Already in Day')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /Queue/ }));
    await user.click(await screen.findByRole('option', { name: 'Night' }));
    const cap = within(dialog).getByRole('textbox', { name: 'Not more than: Wand handle' });
    expect(cap).toHaveValue('');
    await user.click(within(dialog).getByRole('button', { name: 'Put into queue' }));
    await waitFor(() =>
      expect(posted).toEqual([
        expect.objectContaining({
          queueId: 'night',
          rows: [{ plateIds: [X10], targets: { [HANDLE]: null } }],
        }),
      ]),
    );
  });
});
