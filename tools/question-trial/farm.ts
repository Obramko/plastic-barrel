import type { ReadAs } from '../../packages/api/src/read-as.ts';

/** The moment every question of the trial is asked at: Tuesday, 14:00 in UTC. */
export const NOW = new Date('2026-12-22T14:00:00Z');

const at = (day: number, time: string) => `2026-12-${day}T${time}:00Z`;

function printer(name: string, over: Record<string, unknown> = {}) {
  return {
    id: name.toLowerCase(),
    name,
    location: { id: 'home', name: 'Cat house' },
    place: null,
    mode: 'auto',
    needsCheck: null,
    state: 'idle',
    snapshot: { stateMessage: null, job: { progress: null, pauseCause: null, message: null } },
    remainingS: null,
    endsAt: null,
    waitingSince: null,
    coolingUntil: null,
    warnings: [],
    spool: null,
    cameras: [{ name: 'Whisker cam', enabled: true, snapshotUrl: 'http://camera/' }],
    hiddenCameras: [],
    ...over,
  };
}
const printing = (progress: number, endsAt: string) => ({
  state: 'printing',
  endsAt,
  snapshot: { stateMessage: null, job: { progress, pauseCause: null, message: null } },
});
const loaded = (material: string, colour: string, remainingG: number) => ({
  spool: { material, colour, remainingG, filamentName: null, vendor: 'Purr' },
});

export const PRINTERS = [
  printer('Luna', { ...printing(0.42, at(22, '18:40')), ...loaded('PETG', 'black', 640) }),
  printer('Tiger', {
    state: 'awaiting_clear',
    waitingSince: at(22, '13:10'),
    ...loaded('PETG', 'black', 310),
  }),
  printer('Felix', { ...printing(0.9, at(22, '15:20')), ...loaded('PLA', 'white', 85) }),
  printer('Mia', loaded('PLA', 'red', 720)),
  printer('Oscar', { needsCheck: { reason: 'print_failed' }, ...loaded('PLA', 'white', 400) }),
  printer('Mittens', {
    mode: 'out_of_service',
    repair: {
      since: at(20, '09:00'),
      name: 'whiskers',
      reasons: ['clogged_nozzle'],
      note: 'waiting for a new nozzle',
    },
  }),
  printer('Simba', { state: 'offline' }),
];

const run = (
  id: string,
  printerId: string,
  plate: string,
  from: string,
  to: string | null,
  over: Record<string, unknown> = {},
) => ({
  id,
  printerId,
  printerName: PRINTERS.find((one) => one.id === printerId)?.name ?? null,
  plate: { name: plate },
  path: null,
  source: 'manager',
  startedByName: null,
  state: to === null ? 'printing' : 'ended',
  outcome: to === null ? null : 'complete',
  reason: null,
  yields: plate === 'Wand handles' ? { handle: 8 } : { clip: 30 },
  rejects: {},
  reachedAt: { printing: from, ...(to === null ? {} : { ended: to }) },
  createdAt: from,
  ...over,
});
const OPEN = [
  run('r9', 'luna', 'Wand handles', at(22, '09:40'), null),
  run('r8', 'felix', 'Feather clips', at(22, '11:20'), null, { startedByName: 'socks' }),
];
const ENDED = [
  run('r7', 'tiger', 'Wand handles', at(22, '04:10'), at(22, '13:10')),
  run('r6', 'oscar', 'Feather clips', at(22, '02:00'), at(22, '03:15'), {
    outcome: 'error',
    reason: 'nozzle_clog',
  }),
  run('r5', 'luna', 'Wand handles', at(21, '20:00'), at(22, '05:00'), { rejects: { handle: 3 } }),
  run('r4', 'mia', 'Feather clips', at(21, '09:00'), at(21, '13:00'), { startedByName: 'socks' }),
  run('r3', 'felix', 'Feather clips', at(21, '08:00'), at(21, '12:00')),
];
export const CLEARED = [
  { runId: 'r5', userId: 'u2', at: new Date(at(22, '08:30')) },
  { runId: 'r4', userId: 'u1', at: new Date(at(21, '13:20')) },
  { runId: 'r3', userId: 'u1', at: new Date(at(21, '12:30')) },
];

const spool = (id: string, material: string, colour: string, remainingG: number, on?: string) => ({
  filament: {
    id,
    name: `Yarn ${id}`,
    vendor: 'Purr',
    material,
    colourHex: null,
    namedColour: colour,
    effect: null,
  },
  remainingG,
  state: remainingG < 1000 ? 'started' : 'new',
  printer: on === undefined ? null : { name: on },
});
const SPOOLS = [
  spool('1', 'PETG', 'black', 640, 'Luna'),
  spool('1', 'PETG', 'black', 310, 'Tiger'),
  spool('1', 'PETG', 'black', 1000),
  spool('1', 'PETG', 'black', 1000),
  spool('2', 'PETG', 'orange', 1000),
  spool('3', 'PLA', 'white', 85, 'Felix'),
  spool('3', 'PLA', 'white', 400, 'Oscar'),
  spool('4', 'PLA', 'red', 720, 'Mia'),
];

const row = (
  plate: string,
  orderId: string | null,
  made: number,
  printingNow: number,
  left: number,
) => ({
  orderId,
  plateIds: [plate],
  progress: {
    [plate === 'p1' ? 'handle' : 'clip']: {
      target: made + printingNow + left,
      made,
      printing: printingNow,
      left,
    },
  },
  done: false,
});
const NO_CONDITIONS = { type: 'group', op: 'and', not: false, children: [] };
const QUEUES = [
  {
    id: 'q-day',
    name: null,
    preset: 'day',
    conditions: NO_CONDITIONS,
    teams: [],
    rows: [row('p1', 'o1', 24, 8, 28), row('p2', 'o1', 60, 30, 30)],
    end: { at: at(23, '16:30'), printS: 41_400, plates: 5 },
  },
  {
    id: 'q-manual',
    name: null,
    preset: 'manual',
    conditions: NO_CONDITIONS,
    teams: [],
    rows: [],
    end: null,
  },
  {
    id: 'q-night',
    name: null,
    preset: 'night',
    conditions: NO_CONDITIONS,
    teams: [],
    rows: [],
    end: null,
  },
];

const PAUSED_ORDERS = [
  {
    id: 'o2',
    name: 'Scratching posts',
    state: 'paused',
    deadline: null,
    dates: [{ deadline: null, quantity: 5, made: 0, covered: false }],
    target: { kind: 'product', productId: 'post', kits: 5 },
    needs: [],
  },
];

/** What each route of the farm answers, by its path without the query. */
const ROUTES: Record<string, unknown> = {
  '/api/printers': PRINTERS,
  '/api/scheduler/mode': { mode: 'on', changedAt: null, changedBy: null },
  '/api/scheduler/next': {
    decisions: [
      { printerId: 'mia', sentence: 'Nothing: no queue has a plate for red PLA.', clearedAt: null },
      {
        printerId: 'tiger',
        sentence: 'Starts "Wand handles" from Day.',
        clearedAt: at(22, '17:00'),
      },
    ],
  },
  '/api/hold': { hold: null },
  '/api/print-blocks': { blocks: [], printers: [] },
  '/api/locations': [{ id: 'home', name: 'Cat house' }],
  '/api/visits/forecast': {
    onHold: false,
    locations: [
      {
        locationId: 'home',
        visits: [
          {
            at: at(22, '17:00'),
            userIds: ['u1'],
            printers: [{ printerId: 'tiger', action: 'clear', doneAt: at(22, '17:01') }],
          },
          { at: at(23, '08:00'), userIds: ['u2'], printers: [] },
        ],
      },
    ],
  },
  '/api/presence': [
    { userId: 'u1', username: 'socks', from: at(22, '16:30'), to: at(22, '20:00') },
    { userId: 'u2', username: 'whiskers', from: at(23, '08:00'), to: at(23, '17:00') },
  ],
  '/api/orders': [
    {
      id: 'o1',
      name: 'Holiday wands',
      state: 'active',
      deadline: at(24, '12:00'),
      dates: [{ deadline: at(24, '12:00'), quantity: 60, made: 24, covered: false }],
      target: { kind: 'product', productId: 'wand', kits: 60 },
      needs: [
        { partId: 'handle', required: 60, made: 24, printing: 8, left: 28 },
        { partId: 'clip', required: 120, made: 60, printing: 30, left: 30 },
      ],
    },
  ],
  '/api/pauses': { pauses: [] },
  '/api/named-colours': ['black', 'white', 'red', 'orange'].map((name) => ({
    id: name,
    name,
    otherNames: [],
    deleted: false,
  })),
  '/api/orders/forecast': [{ orderId: 'o1', at: at(23, '16:30'), late: false, dates: [] }],
  '/api/locations/home/queues': QUEUES,
  '/api/spoolman/filaments': {
    spoolman: 'available',
    filaments: [...new Map(SPOOLS.map(({ filament }) => [filament.id, filament])).values()].map(
      ({ namedColour, ...filament }) => ({
        ...filament,
        namedColour: { id: namedColour, name: namedColour },
      }),
    ),
  },
  '/api/spools': {
    spoolman: 'available',
    total: SPOOLS.length,
    linked: { spools: SPOOLS },
    other: { spools: [] },
  },
  '/api/parts': [
    { id: 'handle', name: 'Wand handle' },
    { id: 'clip', name: 'Feather clip' },
  ],
  '/api/products': [
    {
      id: 'wand',
      name: 'Cat wand',
      lines: [
        { partId: 'handle', quantity: 1 },
        { partId: 'clip', quantity: 2 },
      ],
    },
  ],
  '/api/plates': [
    {
      id: 'p1',
      name: 'Wand handles',
      currentVersionId: 'v1',
      versions: [
        {
          id: 'v1',
          number: 1,
          thumbnailUrl: '/api/plate-versions/v1/files/thumbnail',
          durationS: 32_400,
          historyS: null,
          yields: { handle: 8 },
          slots: [{ filamentProfileId: 'petg', grams: 212 }],
        },
      ],
      lastPrintedAt: at(22, '13:10'),
    },
    {
      id: 'p2',
      name: 'Feather clips',
      currentVersionId: 'v2',
      versions: [
        {
          id: 'v2',
          number: 1,
          thumbnailUrl: '/api/plate-versions/v2/files/thumbnail',
          durationS: 14_400,
          historyS: null,
          yields: { clip: 30 },
          slots: [{ filamentProfileId: 'pla', grams: 64 }],
        },
      ],
      lastPrintedAt: at(21, '13:00'),
    },
  ],
  '/api/filament-profiles': [
    { id: 'petg', name: 'Farm PETG', material: 'PETG' },
    { id: 'pla', name: 'Farm PLA', material: 'PLA' },
  ],
};

/** The farm of the trial, as the routes a question reads would answer. */
export const readFarm: ReadAs = async (_, url) => {
  const [path = '', query = ''] = url.split('?');
  if (path === '/api/print-runs') {
    const wanted = new URLSearchParams(query);
    const printerId = wanted.get('printerId');
    const runs = wanted.get('open') === 'true' ? OPEN : [...OPEN, ...ENDED];
    return {
      status: 200,
      body: runs.filter((one) => printerId === null || one.printerId === printerId),
    };
  }
  if (path === '/api/orders' && new URLSearchParams(query).get('state') === 'paused') {
    return { status: 200, body: PAUSED_ORDERS };
  }
  if (/^\/api\/printers\/\w+\/queues$/.test(path)) return { status: 200, body: { own: [] } };
  const body = ROUTES[path];
  return body === undefined ? { status: 404, body: null } : { status: 200, body };
};
