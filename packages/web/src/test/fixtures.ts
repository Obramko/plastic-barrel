import { waitFor } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import type {
  Me,
  Notification,
  Place,
  PrinterModel,
  PrinterProfile,
  PrinterView,
  VisitPlan,
  VisitResponse,
} from '../app/api.ts';
import type { PrintRun } from '../features/printing/queries.ts';
import type {
  Candidate,
  Decision,
  ReservedStart,
  StartDecision,
} from '../features/scheduler/queries.ts';

/** The time the web tests run at; views built here are as the server sent them at this moment. */
export const TEST_NOW = new Date('2026-10-26T23:43:00Z');

export const CAT_TOWER_ID = '00000000-0000-4000-8000-0000000000c1';

/** The location the fixture printers and places are in. */
export const FARM_LOCATION = { id: '00000000-0000-4000-8000-0000000000a1', name: 'Farm' };

/** A rack of three rows and four columns, where the default printer stands at A1. */
export function place(overrides: Partial<Place> = {}): Place {
  return {
    id: CAT_TOWER_ID,
    name: 'Cat tower',
    kind: 'rack',
    rows: 3,
    columns: 4,
    sort: 0,
    locationId: FARM_LOCATION.id,
    powerSourceId: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

/** A printer's place: a cell of the cat tower. */
export function cell(row: number, column: number): PrinterView['place'] {
  return { id: CAT_TOWER_ID, name: 'Cat tower', row, column };
}

export function printer(overrides: Partial<PrinterView> = {}): PrinterView {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Mittens',
    tags: ['small-bed'],
    place: cell(0, 0),
    location: FARM_LOCATION,
    power: null,
    spool: null,
    profileId: null,
    photo: null,
    hiddenTemperatureSeries: [],
    hiddenCameras: [],
    filesFromPrinterId: null,
    mode: 'auto',
    needsCheck: null,
    state: 'idle',
    snapshot: {
      connection: 'online',
      klippy: 'ready',
      stateMessage: null,
      displayMessage: null,
      job: {
        state: 'standby',
        filename: null,
        progress: null,
        printDurationS: null,
        estimatedTotalS: null,
        pauseCause: null,
        message: null,
      },
      heaters: [],
      sensors: [],
      filamentSensors: [],
      steppersEnabled: null,
      axisLimits: null,
      activeTool: null,
      health: { host: null, drivers: [], softwareWarnings: [] },
    },
    capabilities: [],
    cameras: [],
    // Direct access shows the printer's own URLs, which most camera tests check against.
    cameraAccess: 'direct',
    remainingS: null,
    endsAt: null,
    waitingSince: null,
    coolingUntil: null,
    coolingS: 0,
    warnings: [],
    bedLevel: {
      enabled: false,
      availability: 'unknown',
      limitMm: 0.5,
      quickLimitMm: 1,
      latest: { quick: null, controlled: null },
    },
    ...overrides,
  };
}

/** A printer that runs a print with `remainingS` seconds to go. */
export function printing(overrides: Partial<PrinterView> = {}, remainingS = 540): PrinterView {
  const base = printer(overrides);
  return {
    ...base,
    state: 'printing',
    snapshot: {
      ...base.snapshot,
      job: {
        state: 'printing',
        filename: 'laser-mouse_x6.gcode',
        progress: 0.62,
        printDurationS: 3600,
        estimatedTotalS: 3600 + remainingS,
        pauseCause: null,
        message: null,
      },
    },
    remainingS,
    endsAt: new Date(TEST_NOW.getTime() + remainingS * 1000).toISOString(),
    ...overrides,
  };
}

/** A plate the scheduler weighed: "Laser mouse shells" for the order "Laser mice", ending 03:25. */
export function schedulerPlate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    plateId: '00000000-0000-4000-8000-0000000000f1',
    plateName: 'Laser mouse shells',
    versionId: 'version-mice',
    orderId: '00000000-0000-4000-8000-0000000000e1',
    allocation: [{ orderId: '00000000-0000-4000-8000-0000000000e1', parts: {} }],
    queuePriority: 2,
    orderPriority: 1,
    deadlineAtRisk: false,
    hassle: 'normal',
    heatAt: '2026-10-26T23:45:00.000Z',
    printAt: '2026-10-26T23:50:00.000Z',
    endsAt: '2026-10-27T03:25:00.000Z',
    clearAt: '2026-10-27T08:00:00.000Z',
    idleS: 4 * 3600 + 35 * 60,
    addedVisits: 0,
    runoutAt: null,
    spoolFirst: false,
    confirmationReasons: [],
    grams: 140,
    thumbnailUrl: null,
    ...overrides,
  };
}

/** A start of `schedulerPlate` the scheduler chose as the only plate that fits. */
export function schedulerStart(overrides: Partial<StartDecision> = {}): StartDecision {
  return {
    plate: schedulerPlate(),
    rule: 'only_option',
    farmPlan: null,
    awaitsConfirmation: false,
    confirmationReasons: [],
    confirmation: null,
    frozen: false,
    replaces: null,
    powerWaitS: 0,
    thresholdS: 3600,
    followUp: null,
    passedOver: [],
    stretch: null,
    skipped: [],
    measurementFirst: null,
    unmappedSlots: [],
    loadedSpool: null,
    ...overrides,
  };
}

/** The scheduler's decision for the default printer in the mode `on`: a start of `schedulerStart`. */
export function schedulerDecision(overrides: Partial<Decision> = {}): Decision {
  return {
    printerId: '00000000-0000-4000-8000-000000000001',
    likely: false,
    mode: 'on',
    kind: 'start',
    start: schedulerStart(),
    wait: null,
    measure: null,
    explanation: [],
    ...overrides,
  };
}

/**
 * The start the scheduler holds for the default printer: `schedulerPlate`, pre-heat at 23:45, no
 * power wait and no confirmation to wait for.
 */
export function reservedStart(overrides: Partial<ReservedStart> = {}): ReservedStart {
  return {
    printerId: '00000000-0000-4000-8000-000000000001',
    plateId: '00000000-0000-4000-8000-0000000000f1',
    plateName: 'Laser mouse shells',
    heatAt: '2026-10-26T23:45:00.000Z',
    printAt: '2026-10-26T23:50:00.000Z',
    endsAt: '2026-10-27T03:25:00.000Z',
    waitsForPower: false,
    awaitsConfirmation: false,
    confirmation: null,
    preheatSentAt: null,
    ...overrides,
  };
}

/** A run the manager started of the "Laser mice" plate, as `GET /api/print-runs` lists it. */
export function printRun(overrides: Partial<PrintRun> = {}): PrintRun {
  return {
    id: 'run-1',
    printerId: '00000000-0000-4000-8000-000000000021',
    printerName: 'Luna',
    versionId: 'version-1',
    uploadId: null,
    uploadKept: false,
    plate: { id: 'plate-1', name: 'Laser mice', versionNumber: 2 },
    source: 'manager',
    startedBy: 'u',
    startedByName: 'Tabby',
    path: 'laser-mouse_x6.gcode',
    jobId: null,
    state: 'printing',
    outcome: null,
    reason: null,
    yields: {},
    rejects: {},
    excludedParts: {},
    details: null,
    allocation: [],
    slots: [],
    overrides: { block: null, overBudget: false },
    reachedAt: { uploading: '2026-10-26T22:40:00.000Z' },
    changesPassed: 0,
    spoolChanges: [],
    pauseChange: null,
    settledAt: null,
    createdAt: '2026-10-26T22:40:00.000Z',
    upload: null,
    ...overrides,
  };
}

export function visitPlan(overrides: Partial<VisitPlan> = {}): VisitPlan {
  return {
    next: null,
    after: null,
    toleranceMin: 20,
    intervalMin: 0,
    idleAllowance: 0,
    clearMinS: 15,
    inForce: { toleranceMin: 20, intervalMin: 0, idleAllowance: 0, clearMinS: 15 },
    yours: null,
    nearMisses: [],
    coolingMin: 0,
    idleWithinAllowance: [],
    blocked: [],
    onHold: false,
    lastVisitAt: null,
    onMyWay: null,
    ...overrides,
  };
}

/** `GET /api/visit` for a farm of one location: the plan of the fixture location. */
export function visitResponse(plan: VisitPlan = visitPlan()): VisitResponse {
  return { locations: [{ location: FARM_LOCATION, plan }] };
}

/** The views of the production pages, which every role got on the update (spec 6.2c). */
export const PRODUCTION_VIEWS = [
  'catalog.view',
  'orders.view',
  'queues.view',
  'rejects.view',
  'stock.view',
];

export function me(overrides: Partial<Me> = {}): Me {
  return {
    id: '00000000-0000-4000-8000-0000000000aa',
    username: 'whiskers',
    roles: ['operator'],
    // An operator's: production views came to every role with the view permissions (spec 6.2c).
    permissions: [
      'catalog.view',
      'notifications.view',
      'orders.view',
      'printers.operate',
      'printers.view',
      'queues.view',
      'rejects.view',
      'stock.view',
    ],
    ...overrides,
  };
}

export function notification(overrides: Partial<Notification> = {}): Notification {
  return {
    id: '00000000-0000-4000-8000-0000000000b1',
    kind: 'print_finished',
    printerId: '00000000-0000-4000-8000-000000000001',
    printerName: 'Mittens',
    reason: null,
    hold: null,
    bed: null,
    upload: null,
    blockId: null,
    recipientIds: null,
    toGroupChats: true,
    toPrivateChats: true,
    createdAt: '2026-10-26T23:10:00.000Z',
    readAt: null,
    closedAt: null,
    closedReason: null,
    ...overrides,
  };
}

/** A fetch that answers each request with what `handler` returns for its method and path. */
export function fakeFetch(
  handler: (
    method: string,
    path: string,
    body: unknown,
    query: URLSearchParams,
  ) => { status: number; body?: unknown },
): typeof fetch & { calls: { method: string; path: string; body: unknown }[] } {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const fn = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const text = await request.text();
    const type = request.headers.get('content-type') ?? '';
    // A picture or file upload is recorded by its type and size; everything else the app sends is JSON.
    const body: unknown =
      text === ''
        ? undefined
        : type.startsWith('image/') ||
            type.startsWith('application/octet-stream') ||
            type.startsWith('text/x-gcode')
          ? { contentType: type, size: text.length }
          : JSON.parse(text);
    const url = new URL(request.url);
    const path = url.pathname;
    calls.push({ method: request.method, path, body });
    const answer = handler(request.method, path, body, url.searchParams);
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return Object.assign(fn, { calls });
}

export const MITTENS_MODEL_ID = '00000000-0000-4000-8000-0000000000d1';

/** A rectangular bed of `width` x `depth` millimetres, as the server describes it. */
export function rectangle(width: number, depth: number, maxHeight: number) {
  return {
    polygon: [
      [0, 0],
      [width, 0],
      [width, depth],
      [0, depth],
    ],
    exclude: [],
    maxHeight,
    shape: 'rectangle' as const,
    width,
    depth,
    originX: 0,
    originY: 0,
  };
}

export function printerModel(overrides: Partial<PrinterModel> = {}): PrinterModel {
  return {
    id: MITTENS_MODEL_ID,
    vendor: 'Whiskers Works',
    name: 'Whiskers Works Mittens 220',
    technology: 'fff',
    variants: ['0.4', '0.6'],
    bed: rectangle(220, 215, 250),
    imageId: null,
    source: null,
    printerCount: 0,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

export function printerProfile(overrides: Partial<PrinterProfile> = {}): PrinterProfile {
  return {
    id: '00000000-0000-4000-8000-0000000000e1',
    modelId: MITTENS_MODEL_ID,
    name: 'Whiskers Works Mittens 220 0.4 nozzle',
    variant: '0.4',
    nozzleDiameters: [0.4],
    nozzleType: null,
    gcodeFlavor: 'klipper',
    bed: null,
    source: null,
    printerCount: 0,
    createdAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

/** The bed level check settings as the server defaults them (bed level spec 7.3). */
export const BED_DEFAULTS = {
  bedCheck: 'off',
  bedAutoMeasure: 'off',
  bedLimitMm: 0.5,
  bedQuickLimitMm: 0,
  bedIntervalDays: 7,
  bedForceDays: 0,
  bedTempC: 0,
  bedNoPlateTempC: 60,
  bedSoakHeightMm: 10,
  bedSoakMin: 20,
  bedNozzleTempC: 0,
  bedCommand: 'BED_MESH_CALIBRATE PROFILE=plastic_barrel',
} as const;

export type BedKey = keyof typeof BED_DEFAULTS;

/**
 * What a model's, a profile's or a printer's settings answer holds for a group of keys: each value
 * with the level it comes from. `farm` changes the farm's value; `model`, `profile` and `printer`
 * set that level's own values. A profile's answer stops at `profile`, a model's at `model`.
 */
function levelsOf<K extends string>(
  defaults: Record<K, unknown>,
  levels: {
    farm?: Partial<Record<K, unknown>>;
    model?: Partial<Record<K, unknown>>;
    profile?: Partial<Record<K, unknown>>;
    printer?: Partial<Record<K, unknown>>;
  },
  answer: 'model' | 'profile' | 'printer',
) {
  return Object.fromEntries(
    (Object.keys(defaults) as K[]).map((key) => {
      const farm = levels.farm?.[key] ?? defaults[key];
      const model = levels.model?.[key] ?? null;
      const profile = answer === 'model' ? null : (levels.profile?.[key] ?? null);
      const printer = answer === 'printer' ? (levels.printer?.[key] ?? null) : null;
      const value = printer ?? profile ?? model ?? farm;
      const from =
        printer !== null
          ? 'printer'
          : profile !== null
            ? 'profile'
            : model !== null
              ? 'model'
              : 'farm';
      return [
        key,
        {
          value,
          from,
          farm,
          model,
          ...(answer === 'model' ? {} : { profile }),
          ...(answer === 'printer' ? { printer } : {}),
        },
      ];
    }),
  );
}

/** The bed level values of a settings answer (see `levelsOf`). */
export function bedLevels(
  levels: Parameters<typeof levelsOf<BedKey>>[1] = {},
  answer: 'model' | 'profile' | 'printer' = 'model',
) {
  return levelsOf(BED_DEFAULTS, levels, answer);
}

/**
 * The pre-heat, start mesh, lost connection, temperature limit, start cost, file name, printer space
 * and camera access settings as the server defaults them.
 */
export const TIMING_DEFAULTS = {
  preheatMin: 10,
  startMeshMin: 3,
  linkLossIdleS: 60,
  linkLossPrintingMin: 10,
  homeWhileHeating: 'off',
  hostTemperatureLimitC: 80,
  mcuTemperatureLimitC: 80,
  startCost: 1,
  printerFileNamesUtf8: 'on',
  printerPathPrefix: '',
  printerKeepFreeMiB: 0,
  printerKeepFreePct: 0,
  printerDeleteOthersFiles: 'off',
  cameraAccess: 'server',
} as const;

export type TimingKey = keyof typeof TIMING_DEFAULTS;

/** The pre-heat, start mesh, lost connection, temperature limit and start cost values of a settings answer. */
export function timingLevels(
  levels: Parameters<typeof levelsOf<TimingKey>>[1] = {},
  answer: 'model' | 'profile' | 'printer' = 'model',
) {
  return levelsOf(TIMING_DEFAULTS, levels, answer);
}

/** The camera light settings as the server defaults them (camera light spec, section 7). */
export const LIGHT_DEFAULTS = {
  lightAuto: 'off',
  lightIdleMin: 5,
  lightOnDelayS: 2,
  lightOffGraceS: 10,
  lightControl: 'manager',
  lightBrightnessPct: 100,
  lightColour: '#ffffff',
} as const;

export type LightKey = keyof typeof LIGHT_DEFAULTS;

/** The camera light values of a settings answer (see `levelsOf`). */
export function lightLevels(
  levels: Parameters<typeof levelsOf<LightKey>>[1] = {},
  answer: 'model' | 'profile' | 'printer' = 'model',
) {
  return levelsOf(LIGHT_DEFAULTS, levels, answer);
}

/** The service file settings as the server defaults them (M2c spec 5.1 to 5.4). */
export const SERVICE_DEFAULTS = {
  serviceFileCleared: 'on',
  serviceFileAllRejected: 'on',
  serviceFileSomeRejected: 'on',
  serviceFileRepeat: 'on',
  repeatStopsOnShortSpool: 'on',
  serviceFileSpoolReplaced: 'on',
  serviceFileRepair: 'on',
  serviceThumbnails: '32x32/PNG,300x300/PNG',
  serviceThumbnailStyle: 'coloured',
} as const;

export type ServiceKey = keyof typeof SERVICE_DEFAULTS;

/** The service file values of a settings answer (see `levelsOf`). */
export function serviceLevels(
  levels: Parameters<typeof levelsOf<ServiceKey>>[1] = {},
  answer: 'model' | 'profile' | 'printer' = 'model',
) {
  return levelsOf(SERVICE_DEFAULTS, levels, answer);
}

/** The maintenance macros and the macro allow-list as the server defaults them (printer control 6.1, 7.1). */
export const MAINTENANCE_DEFAULTS = {
  loadFilamentMacro: null,
  unloadFilamentMacro: null,
  levelMacro: null,
  bedMeshMacro: null,
  screwsTiltMacro: null,
  coldPullMacro: null,
  allowedMacros: [],
  screwsToleranceMm: 0.05,
} as const;

export type MaintenanceKey = keyof typeof MAINTENANCE_DEFAULTS;

/** The maintenance values of a settings answer (see `levelsOf`). */
export function maintenanceLevels(
  levels: Parameters<typeof levelsOf<MaintenanceKey>>[1] = {},
  answer: 'model' | 'profile' | 'printer' = 'model',
) {
  return levelsOf(MAINTENANCE_DEFAULTS, levels, answer);
}

/** The scheduler's plate choice settings as the server defaults them (scheduler spec 12.1). */
export const SWAP_DEFAULTS = {
  swapStrategy: 'step_by_step',
  swapThresholdMin: 120,
  reservationMinSavingMin: 15,
} as const;

export type SwapKey = keyof typeof SWAP_DEFAULTS;

/**
 * What a location's, a place's or a printer's settings answer holds for the plate choice settings,
 * which go by where a printer stands: each value with the level it comes from. A location's answer
 * stops at `location`, a place's at `place`; a printer's has all of them.
 */
export function swapLevels(
  levels: {
    farm?: Partial<Record<SwapKey, unknown>>;
    location?: Partial<Record<SwapKey, unknown>>;
    place?: Partial<Record<SwapKey, unknown>>;
    printer?: Partial<Record<SwapKey, unknown>>;
  } = {},
  answer: 'location' | 'place' | 'printer' = 'printer',
) {
  return Object.fromEntries(
    (Object.keys(SWAP_DEFAULTS) as SwapKey[]).map((key) => {
      const farm = levels.farm?.[key] ?? SWAP_DEFAULTS[key];
      const location = levels.location?.[key] ?? null;
      const place = answer === 'location' ? null : (levels.place?.[key] ?? null);
      const printer = answer === 'printer' ? (levels.printer?.[key] ?? null) : null;
      const from =
        printer !== null
          ? 'printer'
          : place !== null
            ? 'place'
            : location !== null
              ? 'location'
              : 'farm';
      return [
        key,
        {
          value: printer ?? place ?? location ?? farm,
          from,
          farm,
          location,
          ...(answer === 'location' ? {} : { place }),
          ...(answer === 'printer' ? { printer } : {}),
        },
      ];
    }),
  );
}

/**
 * Clicks a button once it is enabled. "Cleared" stays disabled until the runs the plates wait on are
 * read, since a clear that names no run would skip the server's check that the plate is the one
 * the person saw.
 */
export async function pressWhenEnabled(
  user: ReturnType<typeof userEvent.setup>,
  button: HTMLElement,
): Promise<void> {
  await waitFor(() => {
    if (button.hasAttribute('disabled')) throw new Error('the button is still disabled');
  });
  await user.click(button);
}
