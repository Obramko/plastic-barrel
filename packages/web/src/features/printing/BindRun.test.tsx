import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Me } from '../../app/api.ts';
import { fakeFetch, me, printer, printerProfile, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { BindRunDialog } from './BindRun.tsx';
import type { PrintRun } from './queries.ts';
import { RunHistory } from './RunHistory.tsx';

const clock = new FakeClock(TEST_NOW);

const MITTENS = '00000000-0000-4000-8000-0000000000a1';
const PROFILE = '00000000-0000-4000-8000-0000000000b1';
const MOUSE = '00000000-0000-4000-8000-0000000000c1';
const MOUSE_PLATE = '00000000-0000-4000-8000-0000000000d1';
const MOUSE_V4 = '00000000-0000-4000-8000-0000000000e4';
const MOUSE_V2 = '00000000-0000-4000-8000-0000000000e2';
const BATCH_2 = '00000000-0000-4000-8000-0000000000f2';
const ORDER = '00000000-0000-4000-8000-0000000000f1';

const operator = me({ username: 'tabby', permissions: ['printers.view', 'prints.reject'] });
const viewer = me({ username: 'pepper', permissions: ['printers.view'] });

/** Mittens printed `mouse_v2.gcode` from its own screen: no plate, nothing known about it. */
function external(id: string, createdAt: string, overrides: Partial<PrintRun> = {}): PrintRun {
  return {
    id,
    printerId: MITTENS,
    printerName: 'Mittens',
    versionId: null,
    uploadId: null,
    uploadKept: false,
    plate: null,
    source: 'external',
    startedBy: null,
    startedByName: null,
    path: 'mouse_v2.gcode',
    jobId: null,
    state: 'ended',
    outcome: 'complete',
    reason: null,
    yields: {},
    allocation: [],
    slots: [],
    spoolChanges: [],
    overrides: { block: null, overBudget: false },
    rejects: {},
    excludedParts: {},
    details: null,
    reachedAt: {},
    settledAt: createdAt,
    createdAt,
    upload: null,
    changesPassed: 0,
    pauseChange: null,
    ...overrides,
  } as PrintRun;
}

const first = external('run-first', '2026-10-26T09:05:00.000Z');
const second = external('run-second', '2026-10-25T18:40:00.000Z');
const third = external('run-third', '2026-10-20T10:12:00.000Z');

function plate(id: string, name: string, similarity: number, versions: number[]) {
  return {
    id,
    name,
    similarity,
    latestVersionId: `${id}-v${versions[0]}`,
    versions: versions.map((number) => ({
      id: id === MOUSE_PLATE ? (number === 4 ? MOUSE_V4 : MOUSE_V2) : `${id}-v${number}`,
      number,
      durationS: 2760,
      historyS: null,
      parts: [{ partId: MOUSE, partName: 'Laser mouse', count: id === MOUSE_PLATE ? 1 : 8 }],
    })),
  };
}

const plates = [
  { ...plate(MOUSE_PLATE, 'Laser mouse', 0.9, [4, 2]), latestVersionId: MOUSE_V4 },
  plate('plate-shells', 'Laser mouse shells x8', 0.7, [2]),
  plate('plate-handles', 'Wand handles x4', 0.1, [3]),
  plate('plate-clips', 'Feather clips x12', 0.1, [3]),
  plate('plate-posts', 'Scratching posts x2', 0.05, [1]),
];

const batches = [
  {
    orderId: ORDER,
    orderName: 'Laser mice',
    batchId: BATCH_2,
    batchNumber: 2,
    partId: MOUSE,
    partName: 'Laser mouse',
    remaining: 5,
    accepted: true,
  },
];

function options(versionId: string, sameFile = [second, third]) {
  return {
    plates,
    proposal: {
      versionId,
      allocation: [
        {
          orderId: ORDER,
          orderName: 'Laser mice',
          batchId: BATCH_2,
          batchNumber: 2,
          partId: MOUSE,
          partName: 'Laser mouse',
          count: versionId === MOUSE_V4 ? 1 : 8,
        },
      ],
    },
    batches,
    sameFile: sameFile.map((run) => ({
      id: run.id,
      createdAt: run.createdAt,
      endedAt: run.createdAt,
      outcome: 'complete',
      settled: true,
    })),
  };
}

interface Served {
  user?: Me;
  runs?: PrintRun[];
  sameFile?: PrintRun[];
}

function serve({ user = operator, runs = [first], sameFile }: Served = {}) {
  return fakeFetch((method, path, _body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/print-runs') return { status: 200, body: runs };
    if (path === '/api/printers') {
      return { status: 200, body: [printer({ id: MITTENS, name: 'Mittens', profileId: PROFILE })] };
    }
    if (path === '/api/printer-profiles') {
      return { status: 200, body: [printerProfile({ id: PROFILE, name: 'Cat Tower 0.4' })] };
    }
    if (path === '/api/parts') return { status: 200, body: [] };
    if (path.endsWith('/bind-options')) {
      return { status: 200, body: options(query.get('versionId') ?? MOUSE_V4, sameFile) };
    }
    if (path.endsWith('/bind') && method === 'POST') return { status: 200, body: first };
    return { status: 404, body: { error: 'Not found' } };
  });
}

function bindCalls(fetch: ReturnType<typeof serve>) {
  return fetch.calls.filter((call) => call.path.endsWith('/bind') && call.method === 'POST');
}

describe('binding an external print', () => {
  it('the dialog offers plates of the profile first', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderInApp(<BindRunDialog run={first} onClose={vi.fn()} />, { clock, fetch });

    const radios = await screen.findAllByRole('radio');
    // The nearest names come first; the rest of the profile's plates wait behind one button.
    expect(radios.map((radio) => radio.closest('label')?.textContent)).toEqual([
      expect.stringContaining('Laser mouse'),
      expect.stringContaining('Laser mouse shells x8'),
      expect.stringContaining('Wand handles x4'),
      expect.stringContaining('Feather clips x12'),
    ]);
    expect(radios[0]).toBeChecked();
    expect(screen.queryByText('Scratching posts x2')).toBeNull();

    // A chosen plate with several versions has a picker, on the newest.
    expect(screen.getByRole('button', { name: /version 4/ })).toBeVisible();
    // Where the parts go: the proposal, and what the batch still needs.
    expect(screen.getByText('1 × Laser mouse')).toBeVisible();
    expect(screen.getByText('Needs 5 more.')).toBeVisible();

    await user.click(await screen.findByRole('button', { name: 'All 5 plates of Cat Tower 0.4' }));
    expect(screen.getByText('Scratching posts x2')).toBeVisible();

    // Another plate asks for its own proposal and takes its latest version.
    await user.click(screen.getByRole('radio', { name: /Laser mouse shells x8/ }));
    await waitFor(() => {
      expect(screen.getByText('8 × Laser mouse')).toBeVisible();
    });
  });

  it('binds the plate and version chosen with the allocation and the rejects', async () => {
    const user = userEvent.setup();
    const fetch = serve({ sameFile: [] });
    const onClose = vi.fn();
    renderInApp(<BindRunDialog run={first} onClose={onClose} />, { clock, fetch });

    await screen.findAllByRole('radio');
    await user.click(screen.getByRole('button', { name: 'One more rejected Laser mouse' }));
    expect(screen.getByText('of 1')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Bind 1 run' }));
    await waitFor(() => expect(bindCalls(fetch)).toHaveLength(1));
    expect(bindCalls(fetch)[0]?.body).toEqual({
      versionId: MOUSE_V4,
      allocation: [{ orderId: ORDER, batchId: BATCH_2, partId: MOUSE, count: 1 }],
      rejects: { [MOUSE]: 1 },
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('it asks to bind the other runs of the file', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    renderInApp(<BindRunDialog run={first} onClose={vi.fn()} />, { clock, fetch });

    const also = await screen.findByRole('checkbox', {
      name: /Also bind the 2 other runs of mouse_v2.gcode on Mittens/,
    });
    expect(also).toBeChecked();
    expect(screen.getByText(/Their parts land as good, with “check rejects”/)).toBeVisible();
    // Three runs in all; unticking leaves the one.
    const bind = screen.getByRole('button', { name: 'Bind 3 runs' });
    await user.click(also);
    expect(screen.getByRole('button', { name: 'Bind 1 run' })).toBeVisible();
    await user.click(also);
    await user.click(bind);
    await waitFor(() => expect(bindCalls(fetch)).toHaveLength(1));
    expect(bindCalls(fetch)[0]?.path).toBe('/api/print-runs/run-first/bind');
    expect(bindCalls(fetch)[0]?.body).toMatchObject({
      versionId: MOUSE_V4,
      alsoRunIds: ['run-second', 'run-third'],
    });
  });

  it('a refused bind names the reason and keeps the dialog', async () => {
    const user = userEvent.setup();
    const inner = serve({ sameFile: [] });
    const fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/bind')) {
          return Response.json(
            { error: 'bound already', code: 'run_has_version' },
            { status: 409 },
          );
        }
        return inner(request);
      },
      { calls: inner.calls },
    ) as typeof inner;
    const onClose = vi.fn();
    renderInApp(<BindRunDialog run={first} onClose={onClose} />, { clock, fetch });
    await screen.findAllByRole('radio');
    await user.click(screen.getByRole('button', { name: 'Bind 1 run' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This print is already bound to a plate.',
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it('the card of an external run offers to bind it', async () => {
    const user = userEvent.setup();
    renderInApp(<RunHistory printerId={MITTENS} />, {
      clock,
      fetch: serve({ runs: [first] }),
    });
    await user.click(await screen.findByRole('button', { name: /^Bind to a plate/ }));
    expect(await screen.findByRole('dialog', { name: 'Bind to a plate' })).toBeVisible();
  });

  it('Bind is hidden without prints.reject', async () => {
    renderInApp(<RunHistory printerId={MITTENS} />, {
      clock,
      fetch: serve({ user: viewer, runs: [first] }),
    });
    expect(await screen.findByText('mouse_v2.gcode, no plate')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Bind/ })).toBeNull();
    // The plain list stays: nothing else on the row was taken away.
    expect(within(screen.getByRole('listitem')).getByText('Finished')).toBeVisible();
  });
});
