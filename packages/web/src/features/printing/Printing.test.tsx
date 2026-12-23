import { FakeClock } from '@plastic-barrel/core';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  fakeFetch,
  me,
  pressWhenEnabled,
  printer,
  printRun,
  TEST_NOW,
} from '../../test/fixtures.ts';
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
  heldVersion: null,
  parts: [],
  products: [],
  customerIds: [],
  fileName: null,
  spoolFits: null,
  fit: null,
};
const linked = { ...choice, plateName: 'Bell', versionId: LINKED, onPrinter: false };

/** The `orderId` of each start preview read. */
/** The `versionId` of each start preview read. */
const previewVersions: Array<string | null> = [];
const previewUploads: Array<string | null> = [];

const PICKER = { needs: [], visits: [], customers: [], withoutPlates: [], elsewhere: [] };

function preview(change: Record<string, unknown> = {}) {
  return {
    spool: {
      id: '42',
      filamentId: '7',
      material: 'PLA',
      colour: 'FFCC00',
      remainingG: 640,
      initialG: 1000,
      source: 'spoolman',
      filamentName: 'Whiskers Yellow',
      vendor: 'Meow Filaments',
      multiColourHexes: null,
      multiColourKind: null,
      comment: null,
    },
    tools: [],
    warnings: [],
    runout: [],
    block: null,
    power: { free: true, source: 'Cat room socket' },
    hurdles: [],
    refusals: [],
    strayHeat: false,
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
    plates?: Record<string, unknown>;
    runs?: ReturnType<typeof printRun>[];
    suggestions?: object[];
    filaments?: object[];
    queues?: Record<string, unknown>;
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
          needs: [],
          visits: [],
          customers: [],
          withoutPlates: [],
          elsewhere: [],
          ...options.plates,
        },
      };
    }
    if (path === `/api/printers/${LUNA}/start-preview`) {
      previewVersions.push(query.get('versionId'));
      previewUploads.push(query.get('uploadId'));
      return {
        status: 200,
        body:
          query.get('path') === null
            ? preview(options.preview)
            : preview({
                allocation: [],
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
    if (path === `/api/printers/${LUNA}/queues` && options.queues !== undefined) {
      return { status: 200, body: options.queues };
    }
    if (path === `/api/printers/${LUNA}/row-colour-refusals`) {
      return { status: 200, body: { rowIds: [] } };
    }
    if (path === '/api/filament-profiles/link-suggestions') {
      return { status: 200, body: options.suggestions ?? [] };
    }
    if (path === '/api/spoolman/filaments' && options.filaments !== undefined) {
      const { filaments } = options;
      return {
        status: 200,
        body: { spoolman: 'available', total: filaments.length, filaments },
      };
    }
    if (path === '/api/print-runs') return { status: 200, body: options.runs ?? [] };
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
    if (path === `/api/printers/${LUNA}/mode` && method === 'PUT') {
      view = { ...view, mode: 'manual', needsCheck: { reason: 'left_out_of_service' } };
      return { status: 200, body: view };
    }
    if (path === '/api/printers/needs-check/clear' && method === 'POST') {
      view = { ...view, needsCheck: null };
      return { status: 200, body: [view] };
    }
    if (path === '/api/printers/plate-cleared' && method === 'POST') {
      view = { ...view, state: 'idle' };
      return { status: 200, body: { printers: [view], repeats: [] } };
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
  previewVersions.length = 0;
  previewUploads.length = 0;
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

describe('a tool with a filament entered by hand', () => {
  it('stays out of the spools sent, so the server keeps it', async () => {
    const user = userEvent.setup();
    const manual = {
      id: null,
      filamentId: null,
      material: 'PLA',
      colour: 'pink',
      remainingG: null,
      initialG: null,
      source: 'manual',
    };
    const tools = [
      { slot: 0, profileId: HANDLE, grams: 5, roles: [], from: 'active', spool: manual },
      {
        slot: 1,
        profileId: BASE,
        grams: 5,
        roles: [],
        from: 'macro',
        spool: { ...manual, id: '57', filamentId: '8', source: 'spoolman' },
      },
    ];
    const { fetch } = open({ preview: { tools } });
    await user.click(await screen.findByRole('button', { name: /^Handle and base/ }));
    await user.click(await screen.findByRole('button', { name: 'Start printing' }));
    await waitFor(() => expect(printBody(fetch)?.spools).toEqual([{ slot: 1, spoolId: '57' }]));
  });
});

describe('a file that repeats its plate', () => {
  const props = { startWithVersion: WANDS };
  const row = {
    id: 'row-handles',
    queueId: 'day',
    orderId: null,
    group: 1,
    position: 0,
    plateIds: [WANDS_PLATE],
    targets: { [HANDLE]: 40 },
    rules: {},
    progress: { [HANDLE]: { target: 40, made: 0, printing: 0, left: 40 } },
    done: false,
  };
  const queues = {
    locationId: 'cat-room',
    ownOnly: false,
    own: [],
    location: [
      {
        id: 'day',
        owner: { kind: 'location', id: 'cat-room' },
        preset: 'day',
        name: null,
        position: 1,
        ends: 'any',
        spoolLasts: false,
        rows: [row],
        end: null,
      },
    ],
  };
  const permissions = [...STAFF, 'queues.view'];

  it.each([
    [7, 'The file repeats the plate 7 times.'],
    [null, 'The file repeats the plate without end. Cancel the print when you have enough.'],
  ])('started for no row says how often (%s)', async (passes, sentence) => {
    open({ props, preview: { repeats: { passes } } });
    expect(await screen.findByText(sentence)).toBeVisible();
  });

  it.each([
    [7, 'The file repeats the plate until the row has enough, at most 7 times.'],
    [null, 'The file repeats the plate until the row has enough.'],
  ])('started for a row says it stops at what the row needs (%s)', async (passes, sentence) => {
    open({ props, permissions, queues, preview: { repeats: { passes } } });
    expect(await screen.findByText(sentence)).toBeVisible();
  });

  it('is the only kind that says it', async () => {
    open({ props, preview: { repeats: null } });
    await screen.findByRole('button', { name: 'Start printing' });
    expect(screen.queryByText(/The file repeats/)).toBeNull();
  });
});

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

describe('a printer in repair', () => {
  const startOnLuna = { startWithVersion: WANDS };
  const inRepair = {
    mode: 'out_of_service' as const,
    repair: {
      since: '2026-11-02T08:20:00.000Z',
      userId: null,
      name: 'socks',
      via: 'web' as const,
      reasons: ['clogged_nozzle' as const],
      note: null,
    },
  };
  const refusedInRepair = { refusals: ['out_of_service'] };

  it('the dialog says why it is in repair and offers both ways out', async () => {
    open({ view: inRepair, preview: refusedInRepair, props: startOnLuna });
    expect(await screen.findByText('Luna is out of service.')).toBeInTheDocument();
    expect(screen.getByText(/In repair: clogged nozzle · socks/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Switch to manual mode' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Print in repair/ })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Start printing' })).toBeDisabled();
  });

  it('Print in repair starts with printInRepair and says so on the button', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ view: inRepair, preview: refusedInRepair, props: startOnLuna });
    await user.click(await screen.findByRole('checkbox', { name: /Print in repair/ }));
    await user.click(screen.getByRole('button', { name: 'Start printing in repair' }));
    await waitFor(() => expect(printBody(fetch)).toMatchObject({ printInRepair: true }));
  });

  it('Switch to manual mode switches the mode, then asks for the check', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ view: inRepair, preview: refusedInRepair, props: startOnLuna });
    await user.click(await screen.findByRole('button', { name: 'Switch to manual mode' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.path.endsWith('/mode'))?.body).toEqual({
        mode: 'manual',
      }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Before printing on Luna' }),
    ).toBeInTheDocument();
  });

  it('someone who may not operate the printer gets neither and is told who can', async () => {
    open({
      view: inRepair,
      preview: refusedInRepair,
      props: startOnLuna,
      permissions: ['printers.view', 'prints.start'],
    });
    await screen.findByText('Luna is out of service.');
    expect(screen.queryByRole('button', { name: 'Switch to manual mode' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Print in repair/ })).toBeNull();
    expect(screen.getByText(/Someone who may operate printers can/)).toBeInTheDocument();
  });

  it('a start in service sends no printInRepair', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ props: startOnLuna });
    await user.click(await screen.findByRole('button', { name: 'Start printing' }));
    await waitFor(() => expect(printBody(fetch)).toBeDefined());
    expect(printBody(fetch)).not.toHaveProperty('printInRepair');
  });

  it('the plate picker warns at once and offers the switch to manual mode', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ view: inRepair, plates: { refusals: ['out_of_service'] } });
    expect(await screen.findByText('Luna is out of service.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Print in repair/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Switch to manual mode' }));
    await waitFor(() => expect(fetch.calls.some((call) => call.path.endsWith('/mode'))).toBe(true));
  });
});

describe('printing from a printer’s page', () => {
  it('Print lists only printable plates', async () => {
    open();
    expect(await screen.findByRole('heading', { name: 'Print on Luna' })).toBeInTheDocument();
    expect(await screen.findByText('Handle and base')).toBeInTheDocument();
    expect(screen.getByText(/, on Luna$/)).toBeInTheDocument();
    expect(screen.queryByText('Cannot print on Luna')).toBeNull();
  });

  it('a plate with finished prints shows and starts with their time', async () => {
    const user = userEvent.setup();
    open({ plates: { printable: [{ ...choice, historyS: 4800 }, linked] } });
    const timed = await screen.findByRole('button', { name: /^Handle and base/ });
    expect(timed).toHaveTextContent('1 h 20 min');
    expect(within(timed).getByText('Time from finished prints')).toHaveClass('sr-only');
    const bell = screen.getByRole('button', { name: /^Bell/ });
    expect(bell).toHaveTextContent('1 h 30 min');
    expect(within(bell).getByText('Time from the slicer')).toHaveClass('sr-only');
    await user.click(timed);
    const dialog = await screen.findByRole('dialog', { name: /Handle and base/ });
    expect(dialog).toHaveTextContent('version 1, 1 h 20 min');
    expect(within(dialog).getByRole('button', { name: 'Time from finished prints' })).toBeVisible();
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

  // A button keeps its text on one line, so a name with no spaces would widen the page on a phone.
  it('wraps the printer name in Files on Luna', async () => {
    open();
    const files = await screen.findByRole('button', { name: /Files on Luna/ });
    const label = within(files).getByText(/Files on Luna/);
    expect(label).toHaveClass('whitespace-normal', 'wrap-anywhere');
  });

  it('wraps a file name the search finds', async () => {
    const user = userEvent.setup();
    open();
    await user.type(await screen.findByRole('searchbox'), 'cube');
    const file = await screen.findByRole('button', { name: 'calibration-cube.gcode' });
    expect(within(file).getByText('calibration-cube.gcode')).toHaveClass(
      'whitespace-normal',
      'wrap-anywhere',
    );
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

  describe('the last plate printed here', () => {
    const OLD = '00000000-0000-4000-8000-00000000ccc9';
    const printed = printRun({
      id: 'run-old',
      printerId: LUNA,
      versionId: OLD,
      plate: { id: WANDS_PLATE, name: 'Handle and base', versionNumber: 3 },
      state: 'ended',
      outcome: 'complete',
      reachedAt: { uploading: '2026-10-26T22:40:00.000Z', printing: '2026-10-26T22:42:00.000Z' },
    });
    const failed = printRun({
      id: 'run-failed',
      printerId: LUNA,
      versionId: LINKED,
      plate: { id: 'bell', name: 'Bell', versionNumber: 1 },
      state: 'ended',
      outcome: 'error',
    });

    it('Repeat opens the start dialog for the version that printed, and nothing starts yet', async () => {
      const user = userEvent.setup();
      const { fetch } = open({ runs: [failed, printed] });
      const last = await screen.findByRole('region', { name: 'Last print here' });
      expect(last).toHaveTextContent('Handle and base, version 3');
      await user.click(within(last).getByRole('button', { name: 'Repeat' }));
      expect(
        await screen.findByRole('heading', { name: 'Print Handle and base on Luna' }),
      ).toBeInTheDocument();
      await waitFor(() => expect(previewVersions).toContain(OLD));
      expect(printBody(fetch)).toBeUndefined();
    });

    it('offers a one-off file again while the farm keeps it', async () => {
      const user = userEvent.setup();
      const ONE_OFF = '00000000-0000-4000-8000-0000000f0001';
      const keychain = printRun({
        ...printed,
        versionId: null,
        plate: null,
        uploadId: ONE_OFF,
        uploadKept: true,
        path: 'One-off/Keychain cat.gcode',
      });
      const { fetch } = open({
        runs: [keychain],
        preview: {
          allocation: [],
          oneOff: { durationS: 2700, bedTempC: 60, grams: 12.4 },
        },
      });
      const last = await screen.findByRole('region', { name: 'Last print here' });
      expect(last).toHaveTextContent('Keychain cat, no plate');
      await user.click(within(last).getByRole('button', { name: 'Repeat' }));
      expect(
        await screen.findByRole('heading', { name: 'Print Keychain cat.gcode once on Luna' }),
      ).toBeInTheDocument();
      await waitFor(() => expect(previewUploads).toContain(ONE_OFF));
      expect(printBody(fetch)).toBeUndefined();
    });

    it('is left out for a one-off file the farm no longer keeps', async () => {
      open({
        runs: [
          printRun({
            ...printed,
            versionId: null,
            plate: null,
            uploadId: '00000000-0000-4000-8000-0000000f0001',
            uploadKept: false,
          }),
        ],
      });
      await screen.findByText('Bell');
      expect(screen.queryByRole('region', { name: 'Last print here' })).toBeNull();
    });

    it('is left out when the last print has no plate', async () => {
      open({ runs: [{ ...printed, versionId: null, plate: null }] });
      await screen.findByText('Bell');
      expect(screen.queryByRole('region', { name: 'Last print here' })).toBeNull();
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

  it('the picker names the plates of its profile that cannot print here, and why', async () => {
    const user = userEvent.setup();
    const bedOverrun = { axis: 'x', side: 'max', objectsMm: 229, printerMm: 220 };
    open({
      refused: [
        {
          plateId: 'too-long',
          plateName: 'Too long wand',
          versionId: TOO_LONG,
          refusals: ['bed_too_small'],
          bedOverrun,
        },
        // Another profile's plate and a newer version of a plate that prints are not news here.
        {
          plateId: 'kitten',
          plateName: 'Kitten plate',
          versionId: null,
          refusals: ['other_profile'],
          bedOverrun: null,
        },
        {
          plateId: WANDS_PLATE,
          plateName: 'Handle and base',
          versionId: 'newer',
          refusals: ['not_printable'],
          bedOverrun: null,
        },
      ],
    });
    const toggle = await screen.findByText('1 plate cannot print on Luna');
    expect(toggle.closest('details')).not.toHaveAttribute('open');
    await user.click(toggle);
    expect(toggle.closest('details')).toHaveAttribute('open');
    expect(screen.getByText('Too long wand')).toBeInTheDocument();
    expect(
      screen.getByText('The objects reach 229 mm on X, and Luna reaches 220 mm.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Kitten plate')).toBeNull();

    await user.type(screen.getByRole('searchbox'), 'too long');
    expect(await screen.findByText('Too long wand')).toBeInTheDocument();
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
        return {
          status: 200,
          body: { printable, refused: [], hurdles: [], refusals: [], ...PICKER },
        };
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
          body: { printable: [choice], refused: [], hurdles: [], refusals: [], ...PICKER },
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

  it('names the loaded spool by its label: filament, maker, number and grams left', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: /^Handle and base/ }));
    expect(await screen.findByText('Whiskers Yellow PLA')).toBeInTheDocument();
    expect(screen.getByTestId('spool-label-details')).toHaveTextContent(
      'Meow Filaments · №42 · ≈ 640 g left',
    );
    expect(screen.getByTestId('spool-swatch').style.background.toLowerCase()).toBe('#ffcc00');
  });

  it('a short spool shows about 30 g left, the plate needs 45 g', async () => {
    const user = userEvent.setup();
    open({
      preview: { warnings: [{ kind: 'may_run_short', slot: 0, remainingG: 30, neededG: 45 }] },
    });
    await user.click(await screen.findByRole('button', { name: /^Handle and base/ }));
    expect(await screen.findByText(/About 30 g left, the plate needs 45 g/)).toBeInTheDocument();
    expect(screen.getByText(/Spoolman tends to count high/)).toBeInTheDocument();
  });

  it('a corrected spool says so beside its grams, not that Spoolman counts high', async () => {
    const user = userEvent.setup();
    open({
      preview: {
        spool: {
          id: '42',
          filamentId: '7',
          material: 'PLA',
          colour: 'FFCC00',
          remainingG: 30,
          spoolmanG: 64,
          correction: { printerId: null, printerName: 'Tom', share: 0.035 },
          initialG: 1000,
          source: 'spoolman',
          filamentName: 'Whiskers Yellow',
          vendor: 'Meow Filaments',
          multiColourHexes: null,
          multiColourKind: null,
          comment: null,
        },
        warnings: [{ kind: 'may_run_short', slot: 0, remainingG: 30, neededG: 45 }],
      },
    });
    await user.click(await screen.findByRole('button', { name: /^Handle and base/ }));
    expect(await screen.findByText(/About 30 g left, the plate needs 45 g/)).toHaveTextContent(
      /The filament sensor pauses Luna if it runs out/,
    );
    expect(screen.queryByText(/Spoolman tends to count high/)).toBeNull();
    const details = screen.getByTestId('spool-label-details');
    await user.click(within(details).getByRole('button', { name: 'Corrected weight' }));
    expect(details).toHaveTextContent('≈ 64 g left');
    // The warning keeps to what is really left.
    expect(screen.getByText(/About 30 g left/)).toBeInTheDocument();
  });

  it('a spool that runs out says when, who comes and to change it now', async () => {
    const user = userEvent.setup();
    const at = (iso: string) => new Date(iso).toISOString();
    open({
      preview: {
        runout: [
          {
            slot: 0,
            from: at('2026-11-12T18:50:00Z'),
            to: at('2026-11-12T19:20:00Z'),
            untilEnd: false,
            advice: 'change_now',
            idleS: 11 * 3600,
            swapAt: at('2026-11-13T06:00:00Z'),
          },
        ],
      },
    });
    await user.click(await screen.findByRole('button', { name: /^Handle and base/ }));
    expect(await screen.findByText(/The spool runs out between/)).toBeInTheDocument();
    expect(screen.getByText(/a pause of about 11 h/)).toBeInTheDocument();
    expect(screen.getByText('Change the spool now.')).toBeInTheDocument();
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
    await user.click(await screen.findByRole('button', { name: /^Handle and base/ }));
    await screen.findByText(/is not linked to Cat PLA Basic/);
    await user.click(screen.getByRole('radio', { name: 'Save the link' }));
    await user.click(screen.getByRole('button', { name: 'Start printing' }));
    await waitFor(() => expect(printBody(fetch)).toBeDefined());
    expect(printBody(fetch)).toMatchObject({ spool: { save: true } });
  });

  describe('a spool whose profile is new', () => {
    const FRESH = '00000000-0000-4000-8000-0000000000a1';
    const shade = (id: string, name: string) => ({
      id,
      name,
      vendor: 'Tabby',
      material: 'PETG',
      colourHex: '#101010',
      multiColourHexes: null,
      multiColourKind: null,
      namedColour: null,
      effect: null,
      ordinary: false,
    });
    /** The dialog of a plate whose first filament has a profile without links, on the loaded spool. */
    async function dialog(
      filamentId: string,
      options: { permissions?: string[]; preview?: object; slot?: number; proposed?: boolean } = {},
    ) {
      const user = userEvent.setup();
      const { fetch } = open({
        permissions: options.permissions ?? [...STAFF, 'filaments.map'],
        preview: {
          warnings: [{ kind: 'not_linked', slot: options.slot ?? 0, filamentId, profileId: FRESH }],
          names: { parts: {}, profiles: { [FRESH]: 'Tabby PETG 15 December' } },
          ...options.preview,
        },
        suggestions:
          options.proposed === false
            ? []
            : [
                {
                  filamentProfileId: FRESH,
                  from: { id: 'fp-september', name: 'Tabby PETG 18 September' },
                  filamentIds: ['7', '9'],
                },
              ],
        filaments: [shade('7', 'Black'), shade('9', 'Orange'), shade('4', 'White')],
      });
      await user.click(await screen.findByRole('button', { name: /^Handle and base/ }));
      const start = async () => {
        await user.click(screen.getByRole('button', { name: 'Start printing' }));
        await waitFor(() => expect(printBody(fetch)).toBeDefined());
        return printBody(fetch);
      };
      return { user, start };
    }
    const linkAs = { name: /^Link as Tabby PETG 18 September/ };

    it('offers the links of the closest earlier profile', async () => {
      const { user, start } = await dialog('7');
      const choice = await screen.findByRole('radio', linkAs);
      expect(screen.getByRole('radio', { name: 'This time only' })).toBeChecked();
      expect(screen.getByText(/^Links Tabby Black and Tabby Orange\./)).toBeInTheDocument();
      expect(screen.queryByText(/closest earlier profile/)).toBeNull();
      await user.click(choice);
      expect(await start()).toMatchObject({
        spool: {
          save: false,
          links: [{ filamentProfileId: FRESH, filamentIds: ['7', '9'] }],
        },
      });
    });

    it('warns when that one prints with other filaments, and links the loaded one alone', async () => {
      const { user, start } = await dialog('4');
      expect(
        await screen.findByText(
          'Tabby PETG 18 September, the closest earlier profile, prints with Tabby Black and Tabby Orange. The loaded spool is not one of them.',
        ),
      ).toBeInTheDocument();
      expect(screen.queryByRole('radio', linkAs)).toBeNull();
      await user.click(screen.getByRole('radio', { name: 'Save the link' }));
      const body = await start();
      expect(body).toMatchObject({ spool: { save: true, slots: [0] } });
      expect(body).not.toHaveProperty('spool.links');
    });

    it('warns a person who may not link, and offers nothing', async () => {
      await dialog('4', { permissions: STAFF });
      expect(await screen.findByText(/the closest earlier profile/)).toBeInTheDocument();
      expect(screen.queryByRole('radio', { name: 'This time only' })).toBeNull();
    });

    it('links nothing for this time only, and keeps the plain choice without a proposal', async () => {
      const { start } = await dialog('7', { proposed: false });
      expect(await screen.findByRole('radio', { name: 'Save the link' })).toBeInTheDocument();
      expect(screen.queryByRole('radio', linkAs)).toBeNull();
      expect(await start()).toMatchObject({ spool: null });
    });

    it('names the tool whose spool is another one', async () => {
      const spool = (id: string, filamentId: string) => ({
        id,
        filamentId,
        source: 'spoolman',
        material: 'PETG',
        colour: '101010',
        remainingG: 300,
        initialG: 1000,
        filamentName: 'Shade',
        vendor: 'Tabby',
        multiColourHexes: null,
        multiColourKind: null,
        comment: null,
      });
      await dialog('4', {
        slot: 1,
        preview: {
          warnings: [{ kind: 'not_linked', slot: 1, filamentId: '4', profileId: FRESH }],
          tools: [
            { slot: 0, roles: ['a'], spool: spool('70', '7'), empty: false, grams: 10 },
            { slot: 1, roles: ['b'], spool: spool('40', '4'), empty: false, grams: 10 },
          ],
        },
      });
      expect(await screen.findByText(/The spool on T1 is not one of them\./)).toBeInTheDocument();
    });
  });

  it('a needs-check printer opens the check window and goes on after Checked and Cleared', async () => {
    const user = userEvent.setup();
    open({ view: { needsCheck: { reason: 'klipper_error' }, state: 'awaiting_clear' } });
    await user.click(await screen.findByRole('button', { name: /^Handle and base/ }));
    const window = await screen.findByRole('dialog', { name: 'Before printing on Luna' });
    const onward = within(window).getByRole('button', { name: 'Go on to print' });
    expect(onward).toBeDisabled();
    await user.click(within(window).getByRole('button', { name: 'Checked' }));
    await pressWhenEnabled(user, await within(window).findByRole('button', { name: 'Cleared' }));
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
    await user.click(await screen.findByRole('button', { name: /^Handle and base/ }));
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
    await user.click(await screen.findByRole('button', { name: /^Handle and base/ }));
    await user.click(await screen.findByRole('checkbox', { name: /Start anyway/ }));
    await user.click(screen.getByRole('button', { name: 'Start through the block' }));
    await waitFor(() => expect(printBody(fetch)).toBeDefined());
    expect(printBody(fetch)).toMatchObject({ overrideBlock: true });
  });

  it('start when power is free sends power wait', async () => {
    const user = userEvent.setup();
    const { fetch } = open({ preview: { power: { free: false, source: 'Cat room socket' } } });
    await user.click(await screen.findByRole('button', { name: /^Handle and base/ }));
    await screen.findByRole('radio', { name: /Start when power is free/ });
    expect(screen.queryByRole('radio', { name: /Start now/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Start printing' }));
    await waitFor(() => expect(printBody(fetch)).toBeDefined());
    expect(printBody(fetch)).toMatchObject({ power: 'wait' });
  });
});

describe('the print dialog', () => {
  const part = { partId: HANDLE, name: 'Wand handle', count: 4 };
  const wand = { id: 'wand', name: 'Cat wand' };
  const fit = (waitS: number) => ({
    visitAt: TEST_NOW.toISOString(),
    waitS,
    close: waitS < 900,
    missedAt: null,
    missedByS: null,
  });
  const near = { ...choice, plateName: 'Near', plateId: 'near', parts: [part], fit: fit(600) };
  const far = {
    ...choice,
    plateName: 'Far',
    plateId: 'far',
    parts: [part],
    products: [wand],
    fit: fit(6000),
  };
  const need = {
    orderId: '0-Cat wands',
    orderName: 'Cat wands',
    customerId: null,
    deadline: null,
    spoolRefused: false,
    parts: [{ partId: HANDLE, name: 'Wand handle', remaining: 14 }],
  };

  it('opens on what is needed, the plate closest to a visit first', async () => {
    open({ plates: { printable: [far, near], needs: [need], visits: [] } });
    expect(await screen.findByRole('radio', { name: 'Needed now 1' })).toBeChecked();
    expect(screen.getByText('Cat wands')).toBeInTheDocument();
    expect(screen.getByText('short of Wand handle 14')).toBeInTheDocument();
  });

  it('names the day of a visit past tomorrow', async () => {
    const day = 24 * 3600 * 1000;
    const at = (days: number) => new Date(TEST_NOW.getTime() + days * day).toISOString();
    open({
      plates: {
        printable: [near],
        visits: [
          { at: at(0), printers: 1 },
          { at: at(1), printers: 1 },
          { at: at(3), printers: 1 },
        ],
      },
    });
    const line = (await screen.findByText('Next visits:')).parentElement;
    expect(line?.textContent).toMatch(/tomorrow \d\d:\d\d \(1\)/);
    expect(line?.textContent).toMatch(/Oct (29|30), \d\d:\d\d \(1\)/);
    expect(line?.textContent?.match(/tomorrow/g)).toHaveLength(1);
  });

  it('says when filters, not the printer, hide an order’s plates', async () => {
    const user = userEvent.setup();
    const base = { partId: 'base', name: 'Post base', count: 2 };
    const other = {
      ...need,
      orderName: 'Posts',
      parts: [{ partId: 'base', name: 'Post base', remaining: 6 }],
    };
    const posts = { ...choice, plateName: 'Posts', plateId: 'posts', parts: [base] };
    open({
      plates: { printable: [{ ...near, spoolFits: false }, posts], needs: [need, other] },
    });
    await user.click(await screen.findByRole('checkbox', { name: 'Fits the spool on Luna' }));
    expect(await screen.findByText('The filters hide the plates of this order.')).toBeVisible();
    expect(screen.queryByText('No plate of this order prints on Luna.')).toBeNull();
  });

  it('lists service plates in a group of their own after what is needed', async () => {
    const sweep = { ...choice, plateName: 'Bed sweep', plateId: 'sweep', parts: [], service: true };
    open({ plates: { printable: [sweep, near], needs: [need] } });
    const service = await screen.findByRole('heading', { name: /^Service/ });
    const groups = screen
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent ?? '');
    expect(groups.findIndex((text) => text.startsWith('Cat wands'))).toBeLessThan(
      groups.indexOf(service.textContent ?? ''),
    );
    expect(
      within(service.closest('section') as HTMLElement).getByRole('button', { name: /^Bed sweep/ }),
    ).toBeVisible();
  });

  it('opens on products when nothing is needed', async () => {
    open({ plates: { printable: [far], needs: [] } });
    expect(await screen.findByRole('radio', { name: 'Products' })).toBeChecked();
    expect(await screen.findByRole('heading', { name: /Cat wand/ })).toBeInTheDocument();
  });

  it('a search finds a plate by its part and says so', async () => {
    const user = userEvent.setup();
    open({ plates: { printable: [near], needs: [] } });
    await user.type(await screen.findByRole('searchbox'), 'wand');
    expect(await screen.findByText('part: Wand handle')).toBeInTheDocument();
  });

  it('an empty search names a plate of another profile', async () => {
    const user = userEvent.setup();
    open({
      plates: {
        printable: [near],
        elsewhere: [{ plateName: 'Cat tunnel', profileName: 'Kitten Mini 0.6' }],
      },
    });
    await user.type(await screen.findByRole('searchbox'), 'tunnel');
    expect(await screen.findByText(/Kitten Mini 0.6 has 1 plate with this name/)).toBeVisible();
  });

  describe('several tools', () => {
    const tools = [
      {
        slot: 0,
        profileId: HANDLE,
        grams: 30,
        roles: ['body'],
        from: 'macro',
        spool: {
          id: '42',
          filamentId: '7',
          material: 'PLA',
          colour: '888888',
          remainingG: 20,
          initialG: 1000,
          source: 'spoolman',
        },
      },
      {
        slot: 1,
        profileId: BASE,
        grams: 12,
        roles: ['ears'],
        from: 'macro',
        spool: {
          id: '57',
          filamentId: '8',
          material: 'PETG',
          colour: 'FF88AA',
          remainingG: 500,
          initialG: 1000,
          source: 'spoolman',
        },
      },
    ];
    const short = { kind: 'may_run_short', slot: 0, remainingG: 20, neededG: 30 };
    const unknown = tools.map((tool) =>
      tool.slot === 1 ? { ...tool, spool: null, from: null } : tool,
    );

    async function toStart(previewChange: Record<string, unknown>) {
      const user = userEvent.setup();
      const { fetch } = open({ preview: previewChange });
      await user.click(await screen.findByRole('button', { name: /^Handle and base/ }));
      return { user, fetch };
    }

    it('Twins shows two spools filled from the printer', async () => {
      await toStart({ tools });
      expect(await screen.findByText('A spool for each tool')).toBeInTheDocument();
      expect(screen.getByText('№42')).toBeInTheDocument();
      expect(screen.getByText('PETG')).toBeInTheDocument();
      expect(screen.getByText('№57')).toBeInTheDocument();
      expect(screen.getByText('From the printer: macro T1.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Other spool for T1' })).toBeInTheDocument();
    });

    it('a warning names its tool', async () => {
      await toStart({ tools, warnings: [short] });
      expect(await screen.findByText(/T0: About 20 g left/)).toBeInTheDocument();
    });

    it('a plate of one tool shows that tool alone, with its list, and starts at once', async () => {
      const list = [{ filamentProfileId: 'pla', namedColourIds: [] }];
      const held = { ...tools[1], spool: null, from: null, untracked: list, empty: false };
      const { user, fetch } = await toStart({ tools: [held] });
      expect(await screen.findByText('Not tracked:')).toBeInTheDocument();
      expect(screen.queryByText('A spool for each tool')).toBeNull();
      expect(screen.getByRole('button', { name: 'Other spool for T1' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Start printing' }));
      const printed = () => fetch.calls.filter((call) => call.path.endsWith('/print'));
      await waitFor(() => expect(printed()).toHaveLength(1));
      expect(printed()[0]?.body).toMatchObject({ spools: [{ slot: 1, spoolId: null }] });
    });

    it('an empty tool says so and asks for its spool', async () => {
      const held = { ...tools[1], spool: null, from: null, untracked: null, empty: true };
      await toStart({ tools: [held] });
      expect(await screen.findByText('Empty')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Pick the spool for T1' })).toBeInTheDocument();
    });

    it('a tool without a spool asks first, and the start records it as unknown', async () => {
      const { user, fetch } = await toStart({ tools: unknown });
      await screen.findByText('Spool not known');
      await user.click(screen.getByRole('button', { name: 'Start printing' }));
      expect(await screen.findByText('Start without a spool for T1?')).toBeInTheDocument();
      const printed = () => fetch.calls.filter((call) => call.path.endsWith('/print'));
      expect(printed()).toEqual([]);
      const confirm = screen.getAllByRole('button', { name: 'Start printing' }).at(-1);
      if (confirm === undefined) throw new Error('No confirmation');
      await user.click(confirm);
      await waitFor(() => expect(printed()).toHaveLength(1));
      expect(printed()[0]?.body).toMatchObject({
        spools: [
          { slot: 0, spoolId: '42' },
          { slot: 1, spoolId: null },
        ],
      });
    });
  });
});
