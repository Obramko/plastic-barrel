import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PartDetail } from '../production/PartDetail.tsx';
import { PlateDetail } from '../production/PlateDetail.tsx';
import type { Plate } from '../production/queries.ts';
import { platesForPart } from './PrintForPart.tsx';

const HANDLE = '00000000-0000-4000-8000-0000000000a1';
const CLIP = '00000000-0000-4000-8000-0000000000a2';
const LUNA = '00000000-0000-4000-8000-00000000aaaa';
const TIGER = '00000000-0000-4000-8000-00000000bbbb';
const FOUR = '00000000-0000-4000-8000-00000000d004';
const ONE = '00000000-0000-4000-8000-00000000d001';
/** A plate's one version: the plate's id with `e` for `d`. */
const versionOf = (plateId: string) => plateId.replace(/d(\d{3})$/, 'e$1');

const version = (
  id: string,
  yields: Record<string, number>,
  change: Record<string, unknown> = {},
) => ({
  id,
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
  ...change,
});

const plate = (
  id: string,
  name: string,
  yields: Record<string, number>,
  change: Partial<Plate> = {},
): Plate =>
  ({
    id,
    name,
    printerProfileId: '00000000-0000-4000-8000-00000000ffff',
    requiredTags: [],
    archived: false,
    versions: [version(versionOf(id), yields)],
    ...change,
  }) as Plate;

const handles = () => plate(FOUR, 'Wand handles x4', { [HANDLE]: 4 });
const single = () => plate(ONE, 'One wand handle', { [HANDLE]: 1, [CLIP]: 2 });

describe('platesForPart', () => {
  it('lists the plates that give the part, most per print first, then by name', () => {
    const clips = plate('clips', 'Feather clips', { [CLIP]: 6 });
    const other = plate('other', 'Another handle', { [HANDLE]: 1 });
    const answer = platesForPart([single(), clips, handles(), other], HANDLE);
    expect(answer.map(({ plate: entry, gives }) => [entry.name, gives])).toEqual([
      ['Wand handles x4', 4],
      ['Another handle', 1],
      ['One wand handle', 1],
    ]);
  });

  it('leaves out archived plates and plates with nothing to print', () => {
    const archived = plate('gone', 'Old handles', { [HANDLE]: 2 }, { archived: true });
    const unsliced = plate('raw', 'Raw handles', { [HANDLE]: 2 });
    unsliced.versions = [{ ...unsliced.versions[0], hasFile: false } as Plate['versions'][number]];
    expect(platesForPart([archived, unsliced], HANDLE)).toEqual([]);
  });
});

function serve(plates: Plate[], permissions: string[], previews: Array<string | null> = []) {
  return fakeFetch((_method, path, _body, query) => {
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
          },
        ],
      };
    }
    if (path === '/api/products') return { status: 200, body: [] };
    if (path === '/api/plates') return { status: 200, body: plates };
    const printers = path.match(/^\/api\/plates\/([^/]+)\/printers$/);
    if (printers !== null) {
      const id = printers[1] ?? '';
      return {
        status: 200,
        body: {
          versionId: versionOf(id),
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
              refusals: id === ONE ? [] : ['printing'],
              hurdles: [],
              bedOverrun: null,
              onPrinter: false,
            },
          ],
        },
      };
    }
    if (path === '/api/printers') {
      return {
        status: 200,
        body: [printer({ id: LUNA, name: 'Luna' }), printer({ id: TIGER, name: 'Tiger' })],
      };
    }
    if (path === `/api/printers/${LUNA}/plates`) {
      return {
        status: 200,
        body: {
          printable: plates.map((entry) => ({
            plateId: entry.id,
            plateName: entry.name,
            versionId: versionOf(entry.id),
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
          })),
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
    return { status: 404, body: { error: 'none', code: 'not_found' } };
  });
}

const clock = () => new FakeClock(TEST_NOW);
const START = ['plates.view', 'printers.view', 'prints.start'];

describe('printing from a part’s page', () => {
  it('without the right to start a print there is no Print and the plates are plain chips', async () => {
    renderInApp(<PartDetail partId={HANDLE} />, {
      fetch: serve([handles()], ['plates.view']),
      clock: clock(),
    });
    expect(await screen.findByText('Plate: Wand handles x4 ×4')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Wand handles x4/ })).not.toBeInTheDocument();
  });

  it('Print offers the plates that give the part, each with how many one print gives', async () => {
    const user = userEvent.setup();
    renderInApp(<PartDetail partId={HANDLE} />, {
      fetch: serve([single(), handles()], START),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: 'Print' }));
    const dialog = await screen.findByRole('dialog', { name: 'Print Wand handle' });
    const field = within(dialog).getByRole('button', { name: /Plate/ });
    expect(field).toHaveTextContent('Wand handles x4: 4 per print');
    await user.click(field);
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'Wand handles x4: 4 per print',
      'One wand handle: 1 per print',
    ]);
  });

  it('the start that follows forces no order first', async () => {
    const previews: Array<string | null> = [];
    const user = userEvent.setup();
    renderInApp(<PartDetail partId={HANDLE} />, {
      fetch: serve([handles()], START, previews),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: 'Print' }));
    await user.click(await screen.findByRole('button', { name: 'On to Luna' }));
    await waitFor(() => expect(previews).toEqual([null]));
  });

  it('a plate under “Where it is used” opens the chooser on that plate', async () => {
    const user = userEvent.setup();
    renderInApp(<PartDetail partId={HANDLE} />, {
      fetch: serve([single(), handles()], START),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: /One wand handle/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Print Wand handle' });
    expect(within(dialog).getByRole('button', { name: /Plate/ })).toHaveTextContent(
      'One wand handle: 1 per print',
    );
    expect(await within(dialog).findByRole('radio', { name: /Tiger/ })).toBeEnabled();
  });

  it('says so when no plate gives the part', async () => {
    const user = userEvent.setup();
    renderInApp(<PartDetail partId={HANDLE} />, {
      fetch: serve([plate('clips', 'Feather clips', { [CLIP]: 6 })], START),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: 'Print' }));
    const dialog = await screen.findByRole('dialog', { name: 'Print Wand handle' });
    expect(within(dialog).getByText('No plate gives this part.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Go on' })).toBeDisabled();
  });
});

describe('printing from a plate’s page', () => {
  it('Print asks only for the printer', async () => {
    const previews: Array<string | null> = [];
    const user = userEvent.setup();
    renderInApp(<PlateDetail plateId={FOUR} />, {
      fetch: serve([handles()], START, previews),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: 'Print' }));
    const dialog = await screen.findByRole('dialog', { name: 'Print Wand handles x4' });
    expect(within(dialog).queryByRole('button', { name: /Plate/ })).not.toBeInTheDocument();
    expect(await within(dialog).findByRole('radio', { name: /Tiger/ })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'On to Luna' }));
    await waitFor(() => expect(previews).toEqual([null]));
  });

  it('an archived plate cannot be printed, and the page says why', async () => {
    renderInApp(<PlateDetail plateId={FOUR} />, {
      fetch: serve([{ ...handles(), archived: true }], START),
      clock: clock(),
    });
    expect(await screen.findByRole('button', { name: 'Print' })).toBeDisabled();
    expect(screen.getByText('An archived plate does not print.')).toBeInTheDocument();
  });

  it('a plate with no version ready to print cannot be printed, and the page says why', async () => {
    const raw = handles();
    raw.versions = [{ ...raw.versions[0], hasFile: false } as Plate['versions'][number]];
    renderInApp(<PlateDetail plateId={FOUR} />, { fetch: serve([raw], START), clock: clock() });
    expect(await screen.findByRole('button', { name: 'Print' })).toBeDisabled();
    expect(screen.getByText('No version has a file to print.')).toBeInTheDocument();
  });

  it('without the right to start a print there is no Print', async () => {
    renderInApp(<PlateDetail plateId={FOUR} />, {
      fetch: serve([handles()], ['plates.view']),
      clock: clock(),
    });
    expect(await screen.findByText('Versions')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
  });
});
