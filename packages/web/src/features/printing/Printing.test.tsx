import { FakeClock } from '@plastic-barrel/core';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrintFlow, type PrintFlowProps } from './PrintFlow.tsx';
import { PrintOnPrinter } from './PrintOnPrinter.tsx';

const LUNA = '00000000-0000-4000-8000-00000000aaaa';
const WANDS_PLATE = '00000000-0000-4000-8000-00000000bbb1';
const WANDS = '00000000-0000-4000-8000-00000000ccc1';
const LINKED = '00000000-0000-4000-8000-00000000ccc2';
const TOO_LONG = '00000000-0000-4000-8000-00000000ccc3';
const HANDLE = '00000000-0000-4000-8000-00000000ddd1';
const BASE = '00000000-0000-4000-8000-00000000ddd2';
const STAFF = [
  'printers.view',
  'printers.operate',
  'prints.start',
  'files.upload',
  'files.confirm',
];

const choice = {
  plateId: WANDS_PLATE,
  plateName: 'Handle and base',
  versionId: WANDS,
  versionNumber: 1,
  thumbnailUrl: `/api/plate-versions/${WANDS}/files/thumbnail`,
  durationS: 5400,
  grams: 64,
  onPrinter: true,
};
const linked = { ...choice, plateName: 'Bell', versionId: LINKED, onPrinter: false };

const batch = (orderName: string, batchNumber: number, partId: string, change = {}) => ({
  orderId: `0-${orderName}`,
  orderName,
  batchId: `${orderName}-${batchNumber}`,
  batchNumber,
  partId,
  remaining: 6,
  accepted: true,
  ...change,
});

function preview(change: Record<string, unknown> = {}) {
  return {
    allocation: [
      { orderId: '0-Cat wands', batchId: 'Cat wands-2', partId: HANDLE, count: 1 },
      { orderId: '0-Scratching posts', batchId: 'Scratching posts-1', partId: BASE, count: 1 },
    ],
    spool: {
      id: '42',
      filamentId: '7',
      material: 'PLA',
      colour: 'FFCC00',
      remainingG: 640,
      initialG: 1000,
      source: 'spoolman',
    },
    warnings: [],
    block: null,
    power: { free: true, source: 'Cat room socket' },
    hurdles: [],
    refusals: [],
    strayHeat: false,
    batches: [
      batch('Cat wands', 2, HANDLE),
      batch('Cat wands', 3, HANDLE),
      batch('Scratching posts', 1, BASE),
    ],
    names: { parts: { [HANDLE]: 'Wand handle', [BASE]: 'Scratching post base' }, profiles: {} },
    ...change,
  };
}

/** The flow reopened for a version linked after its plates were read, as Link and print does. */
function LinkedLater({ onReady }: { onReady: (link: () => void) => void }) {
  const [versionId, setVersionId] = useState<string | undefined>(undefined);
  onReady(() => setVersionId(LINKED));
  return (
    <PrintFlow
      key={versionId ?? 'picker'}
      printerId={LUNA}
      onClose={() => {}}
      {...(versionId === undefined ? {} : { startWithVersion: versionId })}
    />
  );
}

function open(
  options: {
    permissions?: string[];
    props?: Partial<PrintFlowProps>;
    preview?: Record<string, unknown>;
    view?: Parameters<typeof printer>[0];
    refused?: Record<string, unknown>[];
  } = {},
) {
  let view = printer({ id: LUNA, name: 'Luna', ...options.view });
  const fetch = fakeFetch((method, path, _body, query) => {
    if (path === '/api/auth/me') {
      return { status: 200, body: me({ permissions: options.permissions ?? STAFF }) };
    }
    if (path === '/api/printers') return { status: 200, body: [view] };
    if (path === `/api/printers/${LUNA}/plates`) {
      return {
        status: 200,
        body: {
          printable: [choice, linked],
          refused: options.refused ?? [],
          hurdles: [],
          refusals: [],
        },
      };
    }
    if (path === `/api/printers/${LUNA}/start-preview`) {
      return {
        status: 200,
        body:
          query.get('path') === null
            ? preview(options.preview)
            : preview({
                allocation: [],
                batches: [],
                file: {
                  sizeBytes: 400_000,
                  modifiedAt: '2026-11-02T10:00:00.000Z',
                  bedTempC: 60,
                  note: { fileNozzleMm: 0.4, profileNozzleMm: 0.4, matches: true },
                },
              }),
      };
    }
    if (path === `/api/printers/${LUNA}/print`) {
      return { status: 202, body: { runId: 'run-1' } };
    }
    if (path === `/api/printers/${LUNA}/heaters-off`) return { status: 204 };
    if (path === '/api/print-runs') return { status: 200, body: [] };
    if (path === `/api/printers/${LUNA}/gcode-files`) {
      return {
        status: 200,
        body: {
          dir: '',
          folders: [],
          files: [
            {
              path: 'calibration-cube.gcode',
              name: 'calibration-cube.gcode',
              sizeBytes: 400_000,
              modifiedAt: '2026-11-02T10:00:00.000Z',
              estimatedTimeS: 1500,
              slicer: null,
              nozzleMm: 0.4,
              bedTempC: 60,
              recorded: null,
              adopted: false,
              wanted: null,
              thumbnailUrl: null,
            },
          ],
        },
      };
    }
    if (path === '/api/printers/needs-check/clear' && method === 'POST') {
      view = { ...view, needsCheck: null };
      return { status: 200, body: [view] };
    }
    if (path === '/api/printers/plate-cleared' && method === 'POST') {
      view = { ...view, state: 'idle' };
      return { status: 200, body: [view] };
    }
    if (path === '/api/hold') return { status: 200, body: { hold: null } };
    return { status: 404 };
  });
  renderInApp(<PrintFlow printerId={LUNA} onClose={() => {}} {...options.props} />, {
    fetch,
    clock: new FakeClock(TEST_NOW),
  });
  return { fetch };
}

const printBody = (fetch: ReturnType<typeof open>['fetch']) =>
  fetch.calls.find((call) => call.path.endsWith('/print'))?.body as Record<string, unknown>;

beforeEach(() => {
  localStorage.clear();
});

const heater = (id: string, kind: 'bed' | 'extruder', target: number) => ({
  id,
  kind,
  temperature: 68.4,
  target,
  power: 0.3,
  maxPower: 1,
});

/** A printer whose job stopped in a bed mesh, its plate cleared, one bed zone still at 70 °C. */
function leftHeating() {
  const { snapshot } = printer();
  return {
    state: 'heating' as const,
    snapshot: {
      ...snapshot,
      heaters: [
        heater('heater_bed', 'bed', 0),
        heater('heater_generic heater_bed_outer', 'bed', 70),
        heater('extruder', 'extruder', 0),
      ],
      job: {
        ...snapshot.job,
        state: 'error',
        message: 'Probe samples exceed samples_tolerance',
      },
    },
  };
}

const refusedForHeat = { refusals: ['heating'], strayHeat: true };

describe('a printer left heating after a failed job', () => {
  const startOnLuna = { startWithVersion: WANDS };

  it('the dialog says what the printer said and which heater holds a target', async () => {
    open({ view: leftHeating(), preview: refusedForHeat, props: startOnLuna });
    expect(await screen.findByText(/Bed outer zone: 70 °C/)).toBeInTheDocument();
    expect(screen.getByText(/Probe samples exceed samples_tolerance/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start printing' })).toBeDisabled();
  });

  it('Turn the heaters off asks, then sends it', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ view: leftHeating(), preview: refusedForHeat, props: startOnLuna });
    await user.click(await screen.findByRole('button', { name: 'Turn the heaters off' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn off the heaters of Luna?' });
    expect(fetch.calls.some((call) => call.path.endsWith('/heaters-off'))).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Turn off' }));
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path.endsWith('/heaters-off'))).toBe(true),
    );
  });

  it('someone who may not operate the printer gets no button', async () => {
    open({
      view: leftHeating(),
      preview: refusedForHeat,
      props: startOnLuna,
      permissions: ['printers.view', 'prints.start'],
    });
    await screen.findByText(/Bed outer zone: 70 °C/);
    expect(screen.queryByRole('button', { name: 'Turn the heaters off' })).toBeNull();
  });

  it('Ignore and start needs an admin and tells who else to ask', async () => {
    open({ view: leftHeating(), preview: refusedForHeat, props: startOnLuna });
    await screen.findByText(/Bed outer zone: 70 °C/);
    expect(screen.queryByRole('checkbox', { name: /Ignore and start/ })).toBeNull();
    expect(screen.getByText(/Only an admin can start over them/)).toBeInTheDocument();
  });

  it('an admin ignores it: the warning stays and the start goes out with overrideHeat', async () => {
    const user = userEvent.setup();
    const { fetch } = open({
      view: leftHeating(),
      preview: refusedForHeat,
      props: startOnLuna,
      permissions: [...STAFF, 'prints.override'],
    });
    await user.click(await screen.findByRole('checkbox', { name: /Ignore and start/ }));
    expect(screen.getByText(/Bed outer zone: 70 °C/)).toBeInTheDocument();
    expect(screen.getByText(/Probe samples exceed samples_tolerance/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start printing' }));
    await waitFor(() => expect(printBody(fetch)).toMatchObject({ overrideHeat: true }));
  });

  it('a start that does not ignore anything sends no overrideHeat', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ props: startOnLuna });
    await user.click(await screen.findByRole('button', { name: 'Start printing' }));
    await waitFor(() => expect(printBody(fetch)).toBeDefined());
    expect(printBody(fetch)).not.toHaveProperty('overrideHeat');
  });

  it('the check window says what the printer said and offers the way out too', async () => {
    open({
      view: { ...leftHeating(), state: 'awaiting_clear', needsCheck: { reason: 'print_failed' } },
      props: startOnLuna,
    });
    await screen.findByRole('heading', { name: 'Before printing on Luna' });
    expect(screen.getByText(/Probe samples exceed samples_tolerance/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Turn the heaters off' })).toBeInTheDocument();
  });

  it('a print that heats keeps its refusal with no way past it', async () => {
    open({
      view: { state: 'heating' },
      preview: { refusals: ['heating'], strayHeat: false },
      props: startOnLuna,
      permissions: [...STAFF, 'prints.override'],
    });
    await screen.findByText('Luna is heating for something else.');
    expect(screen.queryByRole('button', { name: 'Turn the heaters off' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Ignore and start/ })).toBeNull();
  });
});

describe('printing from a printer’s page', () => {
  it('Print lists only printable plates', async () => {
    open();
    expect(await screen.findByRole('heading', { name: 'Print on Luna' })).toBeInTheDocument();
    expect(await screen.findByText('Handle and base')).toBeInTheDocument();
    expect(screen.getByText('on Luna already')).toBeInTheDocument();
    expect(screen.queryByText('Cannot print on Luna')).toBeNull();
  });

  it('the search narrows the plates', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText('Handle and base');
    await user.type(screen.getByRole('searchbox'), 'bell');
    expect(screen.queryByText('Handle and base')).toBeNull();
    expect(screen.getByText('Bell')).toBeInTheDocument();
  });

  it('Files on Luna opens the printer’s files', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: /Files on Luna/ }));
    expect(await screen.findByText('calibration-cube.gcode')).toBeInTheDocument();
  });

  it('Print once opens the dialog without Where the parts go and sends the path', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('button', { name: /Files on Luna/ }));
    await screen.findByText('calibration-cube.gcode');
    await user.click(screen.getByRole('button', { name: 'Print once' }));
    await screen.findByText(/A one-off print: no plate and no parts/);
    expect(screen.queryByText('Where the parts go')).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Start printing' }));
    await waitFor(() => expect(printBody(fetch)).toBeDefined());
    expect(printBody(fetch)).toMatchObject({
      path: 'calibration-cube.gcode',
      sizeBytes: 400_000,
      modifiedAt: '2026-11-02T10:00:00.000Z',
    });
  });

  it('Link to a plate goes on to the start dialog for the new version', async () => {
    open({ props: { startWithVersion: LINKED } });
    expect(await screen.findByRole('heading', { name: 'Print Bell on Luna' })).toBeInTheDocument();
  });

  it('a plate past the printer’s reach says how far each goes', async () => {
    const bedOverrun = { axis: 'x', side: 'max', objectsMm: 229, printerMm: 220 };
    open({
      props: { startWithVersion: TOO_LONG },
      refused: [
        {
          plateId: WANDS_PLATE,
          versionId: TOO_LONG,
          refusals: ['bed_too_small', 'too_many_tools'],
          bedOverrun,
        },
      ],
    });
    expect(
      await screen.findByText('The objects reach 229 mm on X, and Luna reaches 220 mm.'),
    ).toBeInTheDocument();
    expect(screen.getByText('This file needs more tools than Luna has.')).toBeInTheDocument();
    expect(screen.queryByText('This plate cannot print on Luna now.')).toBeNull();
  });

  it('objects below the origin say where they start', async () => {
    const bedOverrun = { axis: 'y', side: 'min', objectsMm: -6.5, printerMm: 0 };
    open({
      props: { startWithVersion: TOO_LONG },
      refused: [
        { plateId: WANDS_PLATE, versionId: TOO_LONG, refusals: ['bed_too_small'], bedOverrun },
      ],
    });
    expect(
      await screen.findByText('The objects start at -6.5 mm on Y, and Luna starts at 0 mm.'),
    ).toBeInTheDocument();
  });

  it('a bed refusal without numbers keeps the plain line', async () => {
    open({
      props: { startWithVersion: TOO_LONG },
      refused: [
        {
          plateId: WANDS_PLATE,
          versionId: TOO_LONG,
          refusals: ['bed_too_small'],
          bedOverrun: null,
        },
      ],
    });
    expect(
      await screen.findByText('The objects of this file do not fit the bed of Luna.'),
    ).toBeInTheDocument();
  });

  it('a version just linked that cannot print says what it lacks', async () => {
    open({
      props: { startWithVersion: TOO_LONG },
      refused: [
        {
          plateId: WANDS_PLATE,
          versionId: TOO_LONG,
          refusals: ['not_printable'],
          bedOverrun: null,
        },
      ],
    });
    expect(
      await screen.findByText('This version has no file, print time or bed temperature.'),
    ).toBeInTheDocument();
  });

  it('a plate the list does not know keeps the general line', async () => {
    open({ props: { startWithVersion: TOO_LONG } });
    expect(await screen.findByText('This plate cannot print on Luna now.')).toBeInTheDocument();
  });

  it('a version just linked waits for the list to be read again', async () => {
    const release = Promise.withResolvers<void>();
    let reads = 0;
    const answers = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me({ permissions: STAFF }) };
      if (path === '/api/printers') {
        return { status: 200, body: [printer({ id: LUNA, name: 'Luna' })] };
      }
      if (path === `/api/printers/${LUNA}/plates`) {
        const printable = reads > 1 ? [choice, linked] : [choice];
        return { status: 200, body: { printable, refused: [], hurdles: [], refusals: [] } };
      }
      if (path === `/api/printers/${LUNA}/start-preview`) return { status: 200, body: preview() };
      return { status: 404 };
    });
    const fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.endsWith('/plates')) {
          reads += 1;
          if (reads > 1) await release.promise;
        }
        return answers(input, init);
      },
      { calls: answers.calls },
    );
    let link = () => {};
    renderInApp(
      <LinkedLater
        onReady={(linkNow) => {
          link = linkNow;
        }}
      />,
      { fetch, clock: new FakeClock(TEST_NOW) },
    );
    await screen.findByText('Handle and base');
    act(() => link());
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    expect(screen.queryByText('This plate cannot print on Luna now.')).toBeNull();
    release.resolve();
    expect(await screen.findByRole('heading', { name: 'Print Bell on Luna' })).toBeInTheDocument();
  });

  it('Link and print lists the printers of the plate’s profile, then starts on the one picked', async () => {
    const user = userEvent.setup();
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me({ permissions: STAFF }) };
      if (path === '/api/printers') {
        return {
          status: 200,
          body: [
            printer({ id: LUNA, name: 'Luna', profileId: 'cat-tower' }),
            printer({ id: 'other', name: 'Kitten', profileId: 'kitten-mini' }),
          ],
        };
      }
      if (path === `/api/printers/${LUNA}/plates`) {
        return {
          status: 200,
          body: { printable: [choice], refused: [], hurdles: [], refusals: [] },
        };
      }
      if (path === `/api/printers/${LUNA}/start-preview`) return { status: 200, body: preview() };
      return { status: 404 };
    });
    renderInApp(<PrintOnPrinter versionId={WANDS} profileId="cat-tower" onClose={() => {}} />, {
      fetch,
      clock: new FakeClock(TEST_NOW),
    });
    await user.click(await screen.findByRole('button', { name: 'Luna' }));
    expect(screen.queryByRole('button', { name: 'Kitten' })).toBeNull();
    expect(
      await screen.findByRole('heading', { name: 'Print Handle and base on Luna' }),
    ).toBeInTheDocument();
  });

  it('the dialog proposes a line for each part', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: /Handle and base/ }));
    expect(await screen.findByText('1 × Wand handle')).toBeInTheDocument();
    expect(screen.getByText('1 × Scratching post base')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /batch 2 of Cat wands/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /batch 1 of Scratching posts/ })).toBeInTheDocument();
  });

  it('choosing no order sends a free line', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('button', { name: /Handle and base/ }));
    await user.click(await screen.findByRole('button', { name: /batch 2 of Cat wands/ }));
    await user.click(await screen.findByRole('option', { name: 'No order: to free stock' }));
    await user.click(screen.getByRole('button', { name: 'Start printing' }));
    await waitFor(() => expect(printBody(fetch)).toBeDefined());
    expect(printBody(fetch)).toMatchObject({
      versionId: WANDS,
      power: 'wait',
      overrideBlock: false,
      allocation: [
        { orderId: null, batchId: null, partId: HANDLE, count: 1 },
        { orderId: '0-Scratching posts', batchId: 'Scratching posts-1', partId: BASE, count: 1 },
      ],
    });
  });

  it('a short spool shows about 30 g left, the plate needs 45 g', async () => {
    const user = userEvent.setup();
    open({
      preview: { warnings: [{ kind: 'may_run_short', slot: 0, remainingG: 30, neededG: 45 }] },
    });
    await user.click(await screen.findByRole('button', { name: /Handle and base/ }));
    expect(await screen.findByText(/About 30 g left, the plate needs 45 g/)).toBeInTheDocument();
  });

  it('a batch whose rules refuse the filament warns once it is picked', async () => {
    const user = userEvent.setup();
    open({
      preview: {
        batches: [
          batch('Cat wands', 2, HANDLE),
          batch('Cat wands', 3, HANDLE, { accepted: false }),
          batch('Scratching posts', 1, BASE),
        ],
      },
    });
    await user.click(await screen.findByRole('button', { name: /Handle and base/ }));
    await user.click(await screen.findByRole('button', { name: /batch 2 of Cat wands/ }));
    await user.click(await screen.findByRole('option', { name: 'batch 3 of Cat wands' }));
    expect(await screen.findByText(/will not count for batch 3 of Cat wands/)).toBeInTheDocument();
  });

  it('a spool that is not linked offers to save the link', async () => {
    const user = userEvent.setup();
    const { fetch } = open({
      permissions: [...STAFF, 'filaments.map'],
      preview: {
        warnings: [{ kind: 'not_linked', slot: 0, filamentId: '7', profileId: 'pla' }],
        names: {
          parts: { [HANDLE]: 'Wand handle', [BASE]: 'Scratching post base' },
          profiles: { pla: 'Cat PLA Basic' },
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: /Handle and base/ }));
    await screen.findByText(/is not linked to Cat PLA Basic/);
    await user.click(screen.getByRole('radio', { name: 'Save the link' }));
    await user.click(screen.getByRole('button', { name: 'Start printing' }));
    await waitFor(() => expect(printBody(fetch)).toBeDefined());
    expect(printBody(fetch)).toMatchObject({ spool: { save: true } });
  });

  it('a needs-check printer opens the check window and goes on after Checked and Cleared', async () => {
    const user = userEvent.setup();
    open({ view: { needsCheck: { reason: 'klipper_error' }, state: 'awaiting_clear' } });
    await user.click(await screen.findByRole('button', { name: /Handle and base/ }));
    const window = await screen.findByRole('dialog', { name: 'Before printing on Luna' });
    const onward = within(window).getByRole('button', { name: 'Go on to print' });
    expect(onward).toBeDisabled();
    await user.click(within(window).getByRole('button', { name: 'Checked' }));
    await user.click(await within(window).findByRole('button', { name: 'Cleared' }));
    await waitFor(() => expect(onward).toBeEnabled());
    await user.click(onward);
    expect(
      await screen.findByRole('heading', { name: 'Print Handle and base on Luna' }),
    ).toBeInTheDocument();
  });

  it('an operator sees no start anyway for a block', async () => {
    const user = userEvent.setup();
    open({
      preview: { block: { id: 'b', note: 'Neighbours sleep', endsAt: '2026-10-27T05:00:00.000Z' } },
    });
    await user.click(await screen.findByRole('button', { name: /Handle and base/ }));
    await screen.findByText(/Only an admin can start through a print block/);
    expect(screen.queryByRole('checkbox', { name: /Start anyway/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Start printing' })).toBeDisabled();
  });

  it('an admin starts through a block', async () => {
    const user = userEvent.setup();
    const { fetch } = open({
      permissions: [...STAFF, 'prints.override'],
      preview: { block: { id: 'b', note: 'Neighbours sleep', endsAt: null } },
    });
    await user.click(await screen.findByRole('button', { name: /Handle and base/ }));
    await user.click(await screen.findByRole('checkbox', { name: /Start anyway/ }));
    await user.click(screen.getByRole('button', { name: 'Start through the block' }));
    await waitFor(() => expect(printBody(fetch)).toBeDefined());
    expect(printBody(fetch)).toMatchObject({ overrideBlock: true });
  });

  it('start when power is free sends power wait', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ preview: { power: { free: false, source: 'Cat room socket' } } });
    await user.click(await screen.findByRole('button', { name: /Handle and base/ }));
    await screen.findByRole('radio', { name: /Start when power is free/ });
    expect(screen.queryByRole('radio', { name: /Start now/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Start printing' }));
    await waitFor(() => expect(printBody(fetch)).toBeDefined());
    expect(printBody(fetch)).toMatchObject({ power: 'wait' });
  });
});
