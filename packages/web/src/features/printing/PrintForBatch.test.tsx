import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { Batch, Plate } from '../production/queries.ts';
import { PrintForBatch, platesForBatch } from './PrintForBatch.tsx';

const HANDLE = '00000000-0000-4000-8000-0000000000a1';
const CLIP = '00000000-0000-4000-8000-0000000000a2';
const LUNA = '00000000-0000-4000-8000-00000000aaaa';
const TIGER = '00000000-0000-4000-8000-00000000bbbb';
const ORDER = '00000000-0000-4000-8000-00000000cccc';
const PLATE = '00000000-0000-4000-8000-00000000dddd';
const VERSION = '00000000-0000-4000-8000-00000000eeee';

const plate = (change: Partial<Plate> = {}, yields: Record<string, number> = { [HANDLE]: 4 }) =>
  ({
    id: PLATE,
    name: 'Wand handles x4',
    printerProfileId: '00000000-0000-4000-8000-00000000ffff',
    requiredTags: [],
    archived: false,
    versions: [
      {
        id: VERSION,
        number: 1,
        createdAt: TEST_NOW.toISOString(),
        durationS: 3600,
        bedTempC: 60,
        yields,
        slots: [],
        roles: [],
        hasFile: true,
        unmapped: [],
        pauseChanges: [],
        filesDeletedAt: null,
      },
    ],
    ...change,
  }) as Plate;

const batch = {
  id: '00000000-0000-4000-8000-000000000b02',
  number: 2,
  quantity: 6,
  state: 'open',
  parts: [{ partId: HANDLE, required: 6, margin: 0, have: 0, running: 0, remaining: 6 }],
} as Batch;

describe('platesForBatch', () => {
  it('lists what the batch lacks, the plate that gives most first', () => {
    const one = plate({ id: 'one', name: 'One handle' }, { [HANDLE]: 1 });
    const other = plate({ id: 'clips', name: 'Clips' }, { [CLIP]: 4 });
    const answer = platesForBatch([one, other, plate()], batch);
    expect(answer.map(({ plate: entry }) => entry.name)).toEqual(['Wand handles x4', 'One handle']);
    expect(answer[0]?.gives).toBe(4);
  });

  it('leaves out a plate with no printable version', () => {
    const empty = plate({ versions: [] });
    expect(platesForBatch([empty], batch)).toEqual([]);
  });
});

describe('print for this batch', () => {
  function serve(previews: Array<string | null>) {
    return fakeFetch((_method, path, _body, query) => {
      if (path === '/api/auth/me') {
        return { status: 200, body: me({ permissions: ['printers.view', 'prints.start'] }) };
      }
      if (path === '/api/plates') return { status: 200, body: [plate()] };
      if (path === `/api/plates/${PLATE}/printers`) {
        return {
          status: 200,
          body: {
            versionId: VERSION,
            printers: [
              {
                id: LUNA,
                name: 'Luna',
                refusals: [],
                hurdles: [],
                bedOverrun: null,
                onPrinter: true,
              },
              {
                id: TIGER,
                name: 'Tiger',
                refusals: ['printing'],
                hurdles: [],
                bedOverrun: null,
                onPrinter: false,
              },
            ],
          },
        };
      }
      if (path === '/api/printers') {
        return { status: 200, body: [printer({ id: LUNA, name: 'Luna' })] };
      }
      if (path === `/api/printers/${LUNA}/plates`) {
        return {
          status: 200,
          body: {
            printable: [
              {
                plateId: PLATE,
                plateName: 'Wand handles x4',
                versionId: VERSION,
                versionNumber: 1,
                thumbnailUrl: null,
                durationS: 3600,
                grams: 41,
                onPrinter: true,
                heldVersion: null,
                parts: [],
                products: [],
                customerIds: [],
                fileName: null,
                spoolFits: null,
                fit: null,
              },
            ],
            refused: [],
            hurdles: [],
            refusals: [],
            needs: [],
            visits: [],
            customers: [],
            withoutPlates: [],
            elsewhere: [],
          },
        };
      }
      if (path === `/api/printers/${LUNA}/start-preview`) {
        previews.push(query.get('orderId'));
        return { status: 500 };
      }
      if (path === '/api/print-runs') return { status: 200, body: [] };
      return { status: 204 };
    });
  }

  const open = (previews: Array<string | null> = []) =>
    renderInApp(
      <PrintForBatch orderId={ORDER} orderName="Cat wands" batch={batch} onClose={vi.fn()} />,
      { fetch: serve(previews), clock: new FakeClock(TEST_NOW) },
    );

  it('a printer that cannot print shows why and cannot be ticked', async () => {
    open();
    const tiger = await screen.findByRole('checkbox', { name: /Tiger/ });
    expect(tiger).toBeDisabled();
    expect(tiger).toHaveAccessibleName(/Tiger is printing\./);
    expect(screen.getByRole('checkbox', { name: /Luna/ })).not.toBeChecked();
  });

  it('the plate says first how much of the batch one print gives', async () => {
    open();
    expect(
      await screen.findByText('Gives 4 of what the batch lacks · Wand handles x4'),
    ).toBeInTheDocument();
  });

  it('each start puts the order’s batch first', async () => {
    const previews: Array<string | null> = [];
    const user = userEvent.setup();
    open(previews);
    await user.click(await screen.findByRole('checkbox', { name: /Luna/ }));
    await user.click(screen.getByRole('button', { name: 'Start on 1 printer' }));
    await waitFor(() => expect(previews).toContain(ORDER));
  });
});
