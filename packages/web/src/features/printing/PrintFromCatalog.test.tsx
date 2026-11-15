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
const FELIX = '00000000-0000-4000-8000-00000000cccc';
const SIMBA = '00000000-0000-4000-8000-00000000dddd';
const FOUR = '00000000-0000-4000-8000-00000000d004';
const ONE = '00000000-0000-4000-8000-00000000d001';
const BIG = '00000000-0000-4000-8000-00000000d010';
const SMALL_BED = '00000000-0000-4000-8000-00000000ffff';
const LARGE_BED = '00000000-0000-4000-8000-00000000fffe';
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
const big = () => plate(BIG, 'Big wand handles', { [HANDLE]: 10 }, { printerProfileId: LARGE_BED });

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

interface Farm {
  plates: Plate[];
  permissions: string[];
  /** Changes to the start preview of a printer. */
  preview?: Record<string, Record<string, unknown>>;
  /** The answer to a start on a printer; a run by default. */
  start?: Record<string, { status: number; body?: unknown }>;
}

interface Seen {
  previews: Array<{ printerId: string; versionId: string | null; orderId: string | null }>;
  starts: Array<{ printerId: string; body: unknown }>;
}

const PRINTERS = [
  { id: LUNA, name: 'Luna', profileId: SMALL_BED },
  { id: TIGER, name: 'Tiger', profileId: SMALL_BED },
  { id: FELIX, name: 'Felix', profileId: SMALL_BED },
  { id: SIMBA, name: 'Simba', profileId: LARGE_BED },
];

const ALLOCATION = [{ orderId: null, batchId: null, partId: HANDLE, count: 4 }];

function startPreview(change: Record<string, unknown> = {}) {
  return {
    allocation: ALLOCATION,
    spool: null,
    tools: [],
    warnings: [],
    runout: [],
    block: null,
    power: null,
    hurdles: [],
    refusals: [],
    bedOverrun: null,
    strayHeat: false,
    batches: [],
    names: { parts: { [HANDLE]: 'Wand handle' }, profiles: {} },
    ...change,
  };
}

function serve(farm: Farm, seen: Seen = { previews: [], starts: [] }) {
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me')
      return { status: 200, body: me({ permissions: farm.permissions }) };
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
    if (path === '/api/plates') return { status: 200, body: farm.plates };
    if (path === '/api/printer-profiles') {
      return {
        status: 200,
        body: [
          { id: SMALL_BED, name: 'Cat 220 0.4' },
          { id: LARGE_BED, name: 'Cat 300 0.6' },
        ],
      };
    }
    const printers = path.match(/^\/api\/plates\/([^/]+)\/printers$/);
    if (printers !== null) {
      const id = printers[1] ?? '';
      const own = farm.plates.find((entry) => entry.id === id)?.printerProfileId;
      return {
        status: 200,
        body: {
          versionId: versionOf(id),
          printers: PRINTERS.map((entry) => ({
            id: entry.id,
            name: entry.name,
            refusals:
              entry.profileId !== own
                ? ['other_profile']
                : entry.id === TIGER && id !== ONE
                  ? ['printing']
                  : [],
            hurdles: [],
            bedOverrun: null,
            onPrinter: entry.id === LUNA,
          })),
        },
      };
    }
    if (path === '/api/printers') {
      return {
        status: 200,
        body: PRINTERS.map((entry) => printer({ id: entry.id, name: entry.name })),
      };
    }
    const preview = path.match(/^\/api\/printers\/([^/]+)\/start-preview$/);
    if (preview !== null) {
      const printerId = preview[1] ?? '';
      seen.previews.push({
        printerId,
        versionId: query.get('versionId'),
        orderId: query.get('orderId'),
      });
      return { status: 200, body: startPreview(farm.preview?.[printerId]) };
    }
    const start = path.match(/^\/api\/printers\/([^/]+)\/print$/);
    if (method === 'POST' && start !== null) {
      const printerId = start[1] ?? '';
      seen.starts.push({ printerId, body });
      return farm.start?.[printerId] ?? { status: 201, body: { runId: `run-${printerId}` } };
    }
    if (path === '/api/print-runs') return { status: 200, body: [] };
    return { status: 404, body: { error: 'none', code: 'not_found' } };
  });
}

const clock = () => new FakeClock(TEST_NOW);
const START = ['plates.view', 'printers.view', 'prints.start'];

async function openPrint(farm: Farm, seen?: Seen) {
  const user = userEvent.setup();
  renderInApp(<PartDetail partId={HANDLE} />, { fetch: serve(farm, seen), clock: clock() });
  await user.click(await screen.findByRole('button', { name: 'Print' }));
  const dialog = await screen.findByRole('dialog', { name: 'Print Wand handle' });
  return { user, dialog };
}

const group = (dialog: HTMLElement, name: string) => within(dialog).getByRole('group', { name });

describe('printing from a part’s page', () => {
  it('without the right to start a print there is no Print and the plates are plain chips', async () => {
    renderInApp(<PartDetail partId={HANDLE} />, {
      fetch: serve({ plates: [handles()], permissions: ['plates.view'] }),
      clock: clock(),
    });
    expect(await screen.findByText('Plate: Wand handles x4 ×4')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Wand handles x4/ })).not.toBeInTheDocument();
  });

  it('each printer profile has its own plate and its own printers to tick', async () => {
    const { user, dialog } = await openPrint({
      plates: [single(), handles(), big()],
      permissions: START,
    });
    const small = await waitFor(() => group(dialog, 'Cat 220 0.4'));
    const field = within(small).getByRole('button', { name: /Plate/ });
    expect(field).toHaveTextContent('4 per print · Wand handles x4');
    expect(await within(small).findByRole('checkbox', { name: /Luna/ })).toBeEnabled();
    expect(within(small).getByRole('checkbox', { name: /Luna/ })).toHaveAccessibleName(
      /Cat tower · A1/,
    );
    expect(within(small).getByRole('checkbox', { name: /Felix/ })).not.toBeChecked();
    const tiger = within(small).getByRole('checkbox', { name: /Tiger/ });
    expect(tiger).toBeDisabled();
    expect(tiger).toHaveAccessibleName(/Tiger is printing\./);
    expect(within(small).queryByRole('checkbox', { name: /Simba/ })).not.toBeInTheDocument();

    const large = group(dialog, 'Cat 300 0.6');
    expect(within(large).getByText('10 per print · Big wand handles')).toBeInTheDocument();
    expect(await within(large).findByRole('checkbox', { name: /Simba/ })).toBeEnabled();

    await user.click(field);
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      '4 per print · Wand handles x4',
      '1 per print · One wand handle',
    ]);
  });

  it('starts every ticked printer with its profile’s plate, with no order first', async () => {
    const seen: Seen = { previews: [], starts: [] };
    const { user, dialog } = await openPrint(
      { plates: [handles(), big()], permissions: START },
      seen,
    );
    const small = await waitFor(() => group(dialog, 'Cat 220 0.4'));
    expect(within(dialog).getByRole('button', { name: 'Start' })).toBeDisabled();
    await within(small).findByRole('checkbox', { name: /Luna/ });
    await user.click(within(small).getByRole('button', { name: 'Select all' }));
    expect(within(small).getByRole('checkbox', { name: /Luna/ })).toBeChecked();
    expect(within(small).getByRole('checkbox', { name: /Felix/ })).toBeChecked();
    const large = group(dialog, 'Cat 300 0.6');
    await user.click(await within(large).findByRole('checkbox', { name: /Simba/ }));

    await user.click(within(dialog).getByRole('button', { name: 'Start on 3 printers' }));
    await waitFor(() => expect(seen.starts).toHaveLength(3));
    expect(
      seen.previews.map(({ printerId, versionId, orderId }) => [printerId, versionId, orderId]),
    ).toEqual([
      [LUNA, versionOf(FOUR), null],
      [FELIX, versionOf(FOUR), null],
      [SIMBA, versionOf(BIG), null],
    ]);
    expect(seen.starts[0]).toEqual({
      printerId: LUNA,
      body: {
        versionId: versionOf(FOUR),
        allocation: ALLOCATION,
        spool: null,
        overrideBlock: false,
        power: 'wait',
      },
    });
    expect(await within(dialog).findAllByText('Print started')).toHaveLength(3);
    expect(within(dialog).getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });

  it('a printer whose spool does not fit the file is not started and offers the usual start', async () => {
    const seen: Seen = { previews: [], starts: [] };
    const { user, dialog } = await openPrint(
      {
        plates: [handles()],
        permissions: START,
        preview: {
          [FELIX]: { warnings: [{ kind: 'not_linked', slot: 0, filamentId: '7', profileId: 'p' }] },
        },
      },
      seen,
    );
    await user.click(await within(dialog).findByRole('checkbox', { name: /Luna/ }));
    await user.click(within(dialog).getByRole('checkbox', { name: /Felix/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Start on 2 printers' }));
    expect(
      await within(dialog).findByText('Not started: the spool does not match the file.'),
    ).toBeInTheDocument();
    expect(seen.starts.map(({ printerId }) => printerId)).toEqual([LUNA]);
    expect(within(dialog).getByRole('button', { name: 'Start Felix by hand' })).toBeInTheDocument();
  });

  it('a printer that refuses the start says why in its row', async () => {
    const { user, dialog } = await openPrint({
      plates: [handles()],
      permissions: START,
      start: { [LUNA]: { status: 409, body: { error: 'busy', code: 'printing' } } },
    });
    await user.click(await within(dialog).findByRole('checkbox', { name: /Luna/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Start on 1 printer' }));
    expect(await within(dialog).findByText('Luna is printing.')).toBeInTheDocument();
  });

  it('a plate under “Where it is used” opens the chooser on that plate', async () => {
    const user = userEvent.setup();
    renderInApp(<PartDetail partId={HANDLE} />, {
      fetch: serve({ plates: [single(), handles()], permissions: START }),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: /One wand handle/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Print Wand handle' });
    expect(within(dialog).getByRole('button', { name: /Plate/ })).toHaveTextContent(
      '1 per print · One wand handle',
    );
    expect(await within(dialog).findByRole('checkbox', { name: /Tiger/ })).toBeEnabled();
  });

  it('says so when no plate gives the part', async () => {
    const { dialog } = await openPrint({
      plates: [plate('clips', 'Feather clips', { [CLIP]: 6 })],
      permissions: START,
    });
    expect(within(dialog).getByText('No plate gives this part.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Start' })).toBeDisabled();
  });
});

describe('printing from a plate’s page', () => {
  it('Print asks only for the printers of the plate’s profile', async () => {
    const seen: Seen = { previews: [], starts: [] };
    const user = userEvent.setup();
    renderInApp(<PlateDetail plateId={FOUR} />, {
      fetch: serve({ plates: [handles(), big()], permissions: START }, seen),
      clock: clock(),
    });
    await user.click(await screen.findByRole('button', { name: 'Print' }));
    const dialog = await screen.findByRole('dialog', { name: 'Print Wand handles x4' });
    expect(within(dialog).queryByRole('button', { name: /Plate/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('group', { name: 'Cat 300 0.6' })).not.toBeInTheDocument();
    expect(await within(dialog).findByRole('checkbox', { name: /Tiger/ })).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox', { name: /Luna/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Start on 1 printer' }));
    await waitFor(() => expect(seen.starts.map(({ printerId }) => printerId)).toEqual([LUNA]));
  });

  it('an archived plate cannot be printed, and the page says why', async () => {
    renderInApp(<PlateDetail plateId={FOUR} />, {
      fetch: serve({ plates: [{ ...handles(), archived: true }], permissions: START }),
      clock: clock(),
    });
    expect(await screen.findByRole('button', { name: 'Print' })).toBeDisabled();
    expect(screen.getByText('An archived plate does not print.')).toBeInTheDocument();
  });

  it('a plate with no version ready to print cannot be printed, and the page says why', async () => {
    const raw = handles();
    raw.versions = [{ ...raw.versions[0], hasFile: false } as Plate['versions'][number]];
    renderInApp(<PlateDetail plateId={FOUR} />, {
      fetch: serve({ plates: [raw], permissions: START }),
      clock: clock(),
    });
    expect(await screen.findByRole('button', { name: 'Print' })).toBeDisabled();
    expect(screen.getByText('No version has a file to print.')).toBeInTheDocument();
  });

  it('without the right to start a print there is no Print', async () => {
    renderInApp(<PlateDetail plateId={FOUR} />, {
      fetch: serve({ plates: [handles()], permissions: ['plates.view'] }),
      clock: clock(),
    });
    expect(await screen.findByText('Versions')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Print' })).not.toBeInTheDocument();
  });
});
