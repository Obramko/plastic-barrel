import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let viewer: string;

const DEFAULTS = {
  language: 'en',
  timeZone: 'UTC',
  visitToleranceMin: 20,
  visitIntervalMin: 0,
  visitIdleAllowance: 0,
  clearMinS: 15,
  chooseTogetherMin: 10,
  groupPick: 'missing_part',
  clearMaxS: 90,
  notificationGroupS: 30,
  closedMessages: 'leave',
  hostTemperatureLimitC: 80,
  mcuTemperatureLimitC: 80,
  onMyWayTimeoutMin: 30,
  deliveryLogDays: 90,
  questionsPerPersonHour: 20,
  questionsPerFarmDay: 200,
  questionsSendLog: 'off',
  questionsAllowPhotos: 'off',
  commandsMode: 'simple',
  smartCommandsPerFarmDay: 50,
  visitNoticeDelayMin: 15,
  spoolRunoutNotice: 'visit',
  spoolRunoutAway: 'farewell',
  visitCallGatherMin: 5,
  visitNextNearMin: 15,
  visitCallTurnMin: 10,
  freePrintersNoticeMin: 5,
  visitLights: 'on',
  configBackupIntervalH: 24,
  configBackupKeepVersions: 50,
  fileBackendImage: 'disk',
  fileBackendConfig: 'database',
  fileReserveMiB: 1024,
  coolingMin: 0,
  offlineNotifyMin: 5,
  linkLossIdleS: 60,
  linkLossPrintingMin: 10,
  leftOnWarnMin: 30,
  pausedHotNozzle: 'warn',
  visitNozzleHeat: 'off',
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
  bedCommand: 'BED_MESH_CALIBRATE PROFILE=plastic_barrel ADAPTIVE=1',
  displayStyleComputer: 'cards',
  displayPlacesComputer: 'all',
  displayStylePhone: 'cards',
  displayPlacesPhone: 'none',
  attentionGroupOrder: ['check', 'clear', 'load_filament', 'paused', 'overrun'],
  animations: 'on',
  tabBadge: 'on',
  searchResults: 'sections',
  walkButtonsComputer: 'beside',
  walkButtonsPhone: 'below',
  walkIntervalS: 10,
  walkLightAhead: 1,
  spoolChangeMaxS: 300,
  spoolTitle: 'filament',
  spoolShowVendor: 'on',
  spoolShowNumber: 'on',
  spoolShowComment: 'off',
  blockMarginPct: 5,
  blockMarginMin: 10,
  blockedPrintsCall: 'off',
  preheatMin: 10,
  startMeshMin: 3,
  startCost: 1,
  dropInMin: 20,
  fullSpoolG: 1000,
  runoutIdleMaxMin: 120,
  lightAuto: 'off',
  lightIdleMin: 5,
  lightOnDelayS: 2,
  lightOffGraceS: 10,
  lightControl: 'manager',
  lightBrightnessPct: 100,
  lightColour: '#ffffff',
  cameraAccess: 'server',
  colourMatchDeltaE: 5,
  printBlocksFeature: 'on',
  aiClientsFeature: 'off',
  spoolAutoArchive: 'off',
  spoolWeightWrite: 'off',
  schedulerMode: 'off',
  plateAutoVersion: 'off',
  fillComputeAt: 'choose',
  plateNameModel: 'off',
  plateNameProfile: 'on',
  plateNameNozzle: 'off',
  plateNameNozzleType: 'off',
  plateNameFilament: 'on',
  filesAutoDistribute: 'off',
  printerPathTemplate: '{customer}/{plate} v{version}',
  printerPathPrefix: '',
  printerKeepFreeMiB: 0,
  printerKeepFreePct: 0,
  printerDeleteOthersFiles: 'off',
  sharedFolderName: 'Shared',
  oneOffKeepDays: 0,
  oneOffFolderName: 'One-off',
  shiftEndAskLeadMin: 180,
  printerUploadConcurrency: 2,
  gcodeMaxMiB: 512,
  projectMaxMiB: 256,
  fileBackendGcode: 'disk',
  gcodeCompress: 'on',
  gcodeCompressLevel: 3,
  versionFilesCleanup: 'off',
  versionFilesKeep: 3,
  versionFilesKeepDays: 90,
  serviceFileCleared: 'on',
  serviceFileAllRejected: 'on',
  serviceFileSomeRejected: 'on',
  serviceFileRepeat: 'on',
  repeatStopsOnShortSpool: 'on',
  serviceFileSpoolReplaced: 'on',
  serviceFileRepair: 'on',
  serviceFileRepairAllRejected: 'on',
  serviceThumbnails: '32x32/PNG,300x300/PNG',
  serviceThumbnailStyle: 'coloured',
  loadFilamentMacro: null,
  unloadFilamentMacro: null,
  levelMacro: null,
  bedMeshMacro: null,
  screwsTiltMacro: null,
  screwsToleranceMm: 0.05,
  coldPullMacro: null,
  allowedMacros: [],
  coldPullHotC: 250,
  coldPullColdC: 90,
  manualReminderMin: 30,
  kioskSessionDays: 14,
  kioskSize: '100',
  kioskDisplayStyle: 'cards',
  kioskDisplayPlaces: 'all',
  kioskBackToOverviewMin: 2,
  kioskScreenSaverMin: 5,
  kioskKeepAwake: 'on',
  kioskCameraLight: 'on',
  publicUrl: '',
  googleClientId: '',
  googleNewUsers: 'off',
  googleDomains: '',
  notifyNowTelegram: 'ring',
  notifyVisitTelegram: 'off',
  notifyDispatcherTelegram: 'ring',
  notifyNowGoogleChat: 'ring',
  notifyVisitGoogleChat: 'off',
  notifyDispatcherGoogleChat: 'ring',
  notifyNowPush: 'ring',
  notifyVisitPush: 'off',
  notifyDispatcherPush: 'ring',
  notifyKinds: '',
};
/** What applies to a person also has the settings only a person or a printer holds. */
const EFFECTIVE_DEFAULTS = {
  ...DEFAULTS,
  displaySortComputer: 'name:asc',
  displaySortPhone: 'name:asc',
  bedMeshView: '2d',
  wakeOnFailure: 'off',
  conditionColumns: 'state,warnings,bed,spool,rejects,failed,time',
  conditionSort: 'state:asc',
  printerFileNamesUtf8: 'on',
  homeWhileHeating: 'off',
  runoutExtraMm: 0,
  quirkBoardFan: 'off',
  quirkScreenPrepares: 'off',
  klipperConfigText: '',
};

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
});

afterAll(async () => {
  await t?.close();
});

const get = (session: string) =>
  t.app.inject({ method: 'GET', url: '/api/settings', cookies: { pb_session: session } });
const put = (session: string, layer: 'farm' | 'mine', payload: unknown) =>
  t.app.inject({
    method: 'PUT',
    url: `/api/settings/${layer}`,
    cookies: { pb_session: session },
    payload: payload as object,
  });

describe('settings API', () => {
  it('answers the defaults on an empty database', async () => {
    const response = await get(viewer);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      farm: DEFAULTS,
      mine: {},
      effective: EFFECTIVE_DEFAULTS,
      fromEnvironment: [],
    });
  });

  it('lets settings.manage change farm values for everyone', async () => {
    const response = await put(admin, 'farm', { language: 'uk', visitToleranceMin: 30 });
    expect(response.statusCode).toBe(200);
    expect(response.json().farm).toEqual({ ...DEFAULTS, language: 'uk', visitToleranceMin: 30 });
    expect((await get(viewer)).json().effective).toMatchObject({
      language: 'uk',
      visitToleranceMin: 30,
    });
  });

  it('lets settings.manage choose where new files are stored and how much space to keep', async () => {
    const response = await put(admin, 'farm', {
      fileBackendImage: 'database',
      fileBackendConfig: 'disk',
      fileReserveMiB: 0,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().farm).toMatchObject({
      fileBackendImage: 'database',
      fileBackendConfig: 'disk',
      fileReserveMiB: 0,
    });
    const restored = await put(admin, 'farm', {
      fileBackendImage: 'disk',
      fileBackendConfig: 'database',
      fileReserveMiB: 1024,
    });
    expect(restored.statusCode).toBe(200);
  });

  it('refuses farm changes without settings.manage', async () => {
    expect((await put(viewer, 'farm', { language: 'en' })).statusCode).toBe(403);
  });

  it('overrides a value for one person and clears it with null', async () => {
    const set = await put(viewer, 'mine', { language: 'en', visitIntervalMin: 0 });
    expect(set.statusCode).toBe(200);
    expect(set.json().mine).toEqual({ language: 'en', visitIntervalMin: 0 });
    expect(set.json().effective).toMatchObject({ language: 'en', visitIntervalMin: 0 });
    expect((await get(admin)).json().effective.language).toBe('uk');

    const cleared = await put(viewer, 'mine', { language: null });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().mine).toEqual({ visitIntervalMin: 0 });
    expect(cleared.json().effective.language).toBe('uk');
  });

  it('keeps the kiosk settings at the farm level and refuses them as a person’s own', async () => {
    const own = await put(viewer, 'mine', { kioskSize: '150' });
    expect(own.statusCode).toBe(400);
    expect(own.json().code).toBe('kiosk_setting');
    const farm = await put(admin, 'farm', { kioskSize: '150', kioskScreenSaverMin: 0 });
    expect(farm.statusCode).toBe(200);
    expect(farm.json().farm).toMatchObject({ kioskSize: '150', kioskScreenSaverMin: 0 });
    expect((await put(admin, 'farm', { kioskSize: '110' })).statusCode).toBe(400);
    expect(
      (await put(admin, 'farm', { kioskSize: '100', kioskScreenSaverMin: 5 })).statusCode,
    ).toBe(200);
  });

  it('refuses a farm-only setting as a personal override', async () => {
    const response = await put(viewer, 'mine', { onMyWayTimeoutMin: 5 });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatch(/onMyWayTimeoutMin/);
  });

  it('lets a person keep their own grouping window and what closed messages get', async () => {
    const set = await put(viewer, 'mine', { notificationGroupS: 120, closedMessages: 'mark' });
    expect(set.statusCode).toBe(200);
    expect(set.json().mine).toMatchObject({ notificationGroupS: 120, closedMessages: 'mark' });
    const shown = (await get(viewer)).json();
    expect(shown.mine).toMatchObject({ notificationGroupS: 120, closedMessages: 'mark' });
    expect(shown.effective).toMatchObject({ notificationGroupS: 120, closedMessages: 'mark' });
    await put(viewer, 'mine', { notificationGroupS: null, closedMessages: null });
  });

  it('no longer knows the Telegram grouping window under its old name', async () => {
    const response = await put(admin, 'farm', { telegramGroupS: 30 });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatch(/telegramGroupS/);
  });

  it('lets a person keep their own camera light auto switch and idle time, and no other light value', async () => {
    const set = await put(viewer, 'mine', { lightAuto: 'on', lightIdleMin: 0 });
    expect(set.statusCode).toBe(200);
    expect(set.json().mine).toMatchObject({ lightAuto: 'on', lightIdleMin: 0 });
    expect(set.json().effective).toMatchObject({ lightAuto: 'on', lightIdleMin: 0 });
    expect((await get(admin)).json().effective).toMatchObject({ lightAuto: 'off' });
    const cleared = await put(viewer, 'mine', { lightAuto: null, lightIdleMin: null });
    expect(cleared.json().mine).not.toHaveProperty('lightAuto');
    expect(cleared.json().mine).not.toHaveProperty('lightIdleMin');
    const refused = await put(viewer, 'mine', { lightOnDelayS: 5 });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/lightOnDelayS/);
  });

  it('refuses a brightness of 0 and an unknown control', async () => {
    expect((await put(admin, 'farm', { lightBrightnessPct: 0 })).statusCode).toBe(400);
    expect((await put(admin, 'farm', { lightControl: 'owner' })).statusCode).toBe(400);
  });

  it.each([
    ['a colour without the hash', { lightColour: 'ffaa00' }],
    ['a three digit colour', { lightColour: '#fa0' }],
  ] as const)('refuses %s as a farm light value with invalid_setting', async (_, payload) => {
    const response = await put(admin, 'farm', payload);
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_setting');
  });

  it('a person keeps their own walk-through values', async () => {
    const changed = await put(viewer, 'mine', { walkButtonsPhone: 'above', walkIntervalS: 20 });
    expect(changed.statusCode).toBe(200);
    const { farm, mine, effective } = (await get(viewer)).json();
    expect(mine).toMatchObject({ walkButtonsPhone: 'above', walkIntervalS: 20 });
    expect(effective).toMatchObject({ walkButtonsPhone: 'above', walkIntervalS: 20 });
    expect(farm).toMatchObject({ walkButtonsPhone: 'below', walkIntervalS: 10 });
    await put(viewer, 'mine', { walkButtonsPhone: null, walkIntervalS: null });
  });

  it('keeps a person’s display, table sort and group order, and clears them with null', async () => {
    const order = ['overrun', 'paused', 'load_filament', 'clear', 'check'];
    const set = await put(viewer, 'mine', {
      displayStylePhone: 'small',
      displaySortComputer: 'state:desc',
      attentionGroupOrder: order,
    });
    expect(set.statusCode).toBe(200);
    expect(set.json().mine).toMatchObject({
      displayStylePhone: 'small',
      displaySortComputer: 'state:desc',
      attentionGroupOrder: order,
    });
    expect(set.json().effective).toMatchObject({
      displayStylePhone: 'small',
      displayStyleComputer: 'cards',
      displaySortComputer: 'state:desc',
      attentionGroupOrder: order,
    });
    const cleared = await put(viewer, 'mine', {
      displayStylePhone: null,
      displaySortComputer: null,
      attentionGroupOrder: null,
    });
    expect(cleared.json().effective).toMatchObject({
      displayStylePhone: 'cards',
      displaySortComputer: 'name:asc',
      attentionGroupOrder: DEFAULTS.attentionGroupOrder,
    });
  });

  it('keeps a person’s condition table and refuses columns it lacks', async () => {
    const set = await put(viewer, 'mine', {
      conditionColumns: 'state,cpu,rejects',
      conditionSort: 'rejects:desc',
    });
    expect(set.statusCode).toBe(200);
    expect(set.json().effective).toMatchObject({
      conditionColumns: 'state,cpu,rejects',
      conditionSort: 'rejects:desc',
    });
    expect((await put(viewer, 'mine', { conditionColumns: 'cpu,rejects' })).statusCode).toBe(400);
    expect((await put(admin, 'farm', { conditionSort: 'rejects:desc' })).statusCode).toBe(400);
    await put(viewer, 'mine', { conditionColumns: null, conditionSort: null });
  });

  it('keeps how a person views a bed mesh, and refuses it for the farm', async () => {
    const set = await put(viewer, 'mine', { bedMeshView: '3d' });
    expect(set.statusCode).toBe(200);
    expect(set.json().effective).toMatchObject({ bedMeshView: '3d' });
    expect((await get(admin)).json().effective).toMatchObject({ bedMeshView: '2d' });
    expect((await put(admin, 'farm', { bedMeshView: '3d' })).statusCode).toBe(400);
    await put(viewer, 'mine', { bedMeshView: null });
  });

  it('sets the farm’s display and group order for everyone without their own', async () => {
    const order = ['clear', 'check', 'load_filament', 'paused', 'overrun'];
    const response = await put(admin, 'farm', {
      displayStyleComputer: 'large',
      displayPlacesComputer: 'first',
      attentionGroupOrder: order,
    });
    expect(response.statusCode).toBe(200);
    expect((await get(viewer)).json().effective).toMatchObject({
      displayStyleComputer: 'large',
      displayPlacesComputer: 'first',
      attentionGroupOrder: order,
    });
    await put(admin, 'farm', {
      displayStyleComputer: 'cards',
      displayPlacesComputer: 'all',
      attentionGroupOrder: DEFAULTS.attentionGroupOrder,
    });
  });

  it('sets the farm values of the bed level check, a decimal and a command among them', async () => {
    const response = await put(admin, 'farm', {
      bedCheck: 'on',
      bedLimitMm: 0.35,
      bedIntervalDays: 14,
      bedCommand: 'BED_MESH_CALIBRATE PROFILE=plastic_barrel METHOD=automatic',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().farm).toMatchObject({
      bedCheck: 'on',
      bedLimitMm: 0.35,
      bedIntervalDays: 14,
      bedCommand: 'BED_MESH_CALIBRATE PROFILE=plastic_barrel METHOD=automatic',
    });
    expect((await get(viewer)).json().effective).toMatchObject({ bedLimitMm: 0.35 });
    await put(admin, 'farm', {
      bedCheck: 'off',
      bedLimitMm: 0.5,
      bedIntervalDays: 7,
      bedCommand: DEFAULTS.bedCommand,
    });
  });

  it('PUT /api/settings/farm accepts colourMatchDeltaE 7.5', async () => {
    const response = await put(admin, 'farm', { colourMatchDeltaE: 7.5 });
    expect(response.statusCode).toBe(200);
    expect(response.json().farm).toMatchObject({ colourMatchDeltaE: 7.5 });
    expect((await put(admin, 'farm', { colourMatchDeltaE: 7.3 })).statusCode).toBe(400);
    await put(admin, 'farm', { colourMatchDeltaE: 5 });
  });

  it.each([
    ['a limit under the smallest', { bedLimitMm: 0.001 }],
    ['a limit over the largest', { bedLimitMm: 5.01 }],
    ['a limit between two steps', { bedLimitMm: 0.123 }],
    ['a command that writes the configuration', { bedCommand: 'SAVE_CONFIG' }],
  ] as const)('refuses %s as a farm bed value with invalid_setting', async (_, payload) => {
    const response = await put(admin, 'farm', payload);
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_setting');
  });

  it('refuses a farm value for the table sort, which is each person’s own', async () => {
    const response = await put(admin, 'farm', { displaySortComputer: 'name:desc' });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('personal_setting');
  });

  it.each([
    ['an unknown setting', 'farm', { catnipLevel: 11 }],
    ['an unknown display style', 'mine', { displayStyleComputer: 'mosaic' }],
    ['an animations value other than on or off', 'mine', { animations: 'auto' }],
    ['a tabBadge value other than on or off', 'mine', { tabBadge: 'auto' }],
    ['an unknown way to show search results', 'mine', { searchResults: 'grid' }],
    ['an unknown button position', 'mine', { walkButtonsComputer: 'around' }],
    ['an interval under 3 s', 'farm', { walkIntervalS: 2 }],
    ['more than 2 neighbours', 'mine', { walkLightAhead: 3 }],
    ['an unknown way to open places', 'farm', { displayPlacesPhone: 'some' }],
    ['a sort by an unknown column', 'mine', { displaySortPhone: 'whiskers:asc' }],
    ['a group order missing a group', 'farm', { attentionGroupOrder: ['check', 'clear'] }],
    [
      'a group order with a group twice',
      'mine',
      { attentionGroupOrder: ['check', 'check', 'load_filament', 'paused', 'overrun'] },
    ],
    ['a group order as one word', 'mine', { attentionGroupOrder: 'check' }],
    ['an unknown language', 'mine', { language: 'de' }],
    ['an unknown time zone', 'mine', { timeZone: 'Catland/Purrville' }],
    ['a UTC offset as the time zone', 'farm', { timeZone: '+05:30' }],
    ['a tolerance over 240 minutes', 'mine', { visitToleranceMin: 241 }],
    ['a negative interval', 'farm', { visitIntervalMin: -1 }],
    ['an idle allowance over 100', 'mine', { visitIdleAllowance: 101 }],
    ['a shortest clearing time over 600 seconds', 'mine', { clearMinS: 601 }],
    ['a longest clearing time over 1800 seconds', 'farm', { clearMaxS: 1801 }],
    ['a fractional grouping window', 'farm', { notificationGroupS: 2.5 }],
    ['a grouping window over 600 seconds', 'mine', { notificationGroupS: 601 }],
    ['a kind of closed message handling that does not exist', 'mine', { closedMessages: 'edit' }],
    ['an on-my-way timeout under 5 minutes', 'farm', { onMyWayTimeoutMin: 4 }],
    ['an on-my-way timeout as a personal override', 'mine', { onMyWayTimeoutMin: 60 }],
    ['a backup interval over a week', 'farm', { configBackupIntervalH: 169 }],
    ['no backup versions kept', 'farm', { configBackupKeepVersions: 0 }],
    ['a picture backend that does not exist', 'farm', { fileBackendImage: 's3' }],
    ['a configuration backup backend that does not exist', 'farm', { fileBackendConfig: 's3' }],
    ['a negative free space reserve', 'farm', { fileReserveMiB: -1 }],
    ['a free space reserve over a TiB', 'farm', { fileReserveMiB: 1048577 }],
    ['a fractional free space reserve', 'farm', { fileReserveMiB: 1.5 }],
    ['a picture backend as a personal override', 'mine', { fileBackendImage: 'database' }],
    ['a backup interval as a personal override', 'mine', { configBackupIntervalH: 12 }],
    ['a cooling time over 120 minutes', 'farm', { coolingMin: 121 }],
    ['a cooling time as a personal override', 'mine', { coolingMin: 10 }],
    ['an offline delay as a personal override', 'mine', { offlineNotifyMin: 10 }],
    ['a left-on threshold over a day', 'farm', { leftOnWarnMin: 1441 }],
    ['a left-on threshold as a personal override', 'mine', { leftOnWarnMin: 10 }],
    ['a command over the length', 'farm', { bedCommand: `BED_MESH_CALIBRATE ${'A'.repeat(1000)}` }],
    ['a bed limit as a personal override', 'mine', { bedLimitMm: 0.3 }],
    ['null for a farm value', 'farm', { language: null }],
    ['a path template that gives no path', 'farm', { printerPathTemplate: '/' }],
    ['a path template with an unknown token', 'farm', { printerPathTemplate: '{cat}' }],
    ['a path prefix that leaves the root', 'farm', { printerPathPrefix: 'farm/../x' }],
    ['nine uploads at once, over the limit of 8', 'farm', { printerUploadConcurrency: 9 }],
    ['a gcode size of 0 MiB', 'farm', { gcodeMaxMiB: 0 }],
    ['a shared folder of dots', 'farm', { sharedFolderName: '..' }],
    ['a path template as a personal override', 'mine', { printerPathTemplate: '{plate}' }],
    ['a public address with a trailing slash', 'farm', { publicUrl: 'https://catfarm.example/' }],
    ['a public address without a scheme', 'farm', { publicUrl: 'farm.catfarm.example' }],
    ['a public address as a personal override', 'mine', { publicUrl: 'https://catfarm.example' }],
    ['an upper-case Google domain', 'farm', { googleDomains: 'CatFarm.example' }],
    ['a Google client ID with spaces', 'farm', { googleClientId: 'whiskers purr' }],
    ['new Google users as a personal override', 'mine', { googleNewUsers: 'on' }],
  ] as const)('refuses %s', async (_, layer, payload) => {
    const response = await put(admin, layer, payload);
    expect(response.statusCode).toBe(400);
  });

  it('stores the public address and the Google sign-in settings', async () => {
    const response = await put(admin, 'farm', {
      publicUrl: 'https://farm.catfarm.example',
      googleClientId: '1234-whiskers.apps.googleusercontent.com',
      googleNewUsers: 'on',
      googleDomains: 'catfarm.example,kittens.example',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().farm).toMatchObject({
      publicUrl: 'https://farm.catfarm.example',
      googleClientId: '1234-whiskers.apps.googleusercontent.com',
      googleNewUsers: 'on',
      googleDomains: 'catfarm.example,kittens.example',
    });
    await put(admin, 'farm', {
      publicUrl: '',
      googleClientId: '',
      googleNewUsers: 'off',
      googleDomains: '',
    });
  });

  it('refuses a farm value for UTF-8 names, which a model, a profile or a printer holds', async () => {
    const response = await put(admin, 'farm', { printerFileNamesUtf8: 'off' });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('printer_only_setting');
  });

  it('stores the farm values of files and printing', async () => {
    const response = await put(admin, 'farm', {
      printerPathTemplate: '{profile}/{plate} v{version}',
      printerPathPrefix: 'farm/',
      plateAutoVersion: 'on',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().farm).toMatchObject({
      printerPathTemplate: '{profile}/{plate} v{version}',
      printerPathPrefix: 'farm/',
      plateAutoVersion: 'on',
    });
    await put(admin, 'farm', {
      printerPathTemplate: '{customer}/{plate} v{version}',
      printerPathPrefix: '',
      plateAutoVersion: 'off',
    });
  });

  it.each([
    'language',
    'timeZone',
    'visitToleranceMin',
    'visitIntervalMin',
    'visitIdleAllowance',
    'clearMinS',
    'clearMaxS',
    'notificationGroupS',
    'closedMessages',
  ])('refuses null for the farm %s and keeps the stored value', async (key) => {
    const before = (await get(admin)).json().farm;
    const response = await put(admin, 'farm', { [key]: null });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatch(key);
    expect((await get(admin)).json().farm).toEqual(before);
  });

  it('accepts a known time zone', async () => {
    const response = await put(viewer, 'mine', { timeZone: 'Europe/Paris' });
    expect(response.json().effective.timeZone).toBe('Europe/Paris');
  });

  it('answers a token with its owner’s settings', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: admin },
      payload: { name: 'scratching-post', permissions: ['printers.view'] },
    });
    await put(admin, 'mine', { visitToleranceMin: 5 });
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/settings',
      headers: { authorization: `Bearer ${created.json().token}` },
    });
    expect(response.json().mine).toEqual({ visitToleranceMin: 5 });
  });

  it('refuses personal changes made with an API token', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: admin },
      payload: { name: 'laser-mouse', permissions: ['printers.view'] },
    });
    const response = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      headers: { authorization: `Bearer ${created.json().token}` },
      payload: { visitToleranceMin: 90 },
    });
    expect(response.statusCode).toBe(403);
    expect((await get(admin)).json().mine).toEqual({ visitToleranceMin: 5 });
  });

  describe('the spool change time', () => {
    it('is one value, the slowest, with no shortest beside it', async () => {
      const shortest = await put(admin, 'farm', { spoolChangeMinS: 100 });
      expect(shortest.statusCode).toBe(400);
      expect(shortest.json().code).toBe('unknown_setting');
      expect((await put(viewer, 'mine', { spoolChangeMaxS: 60 })).statusCode).toBe(200);
      expect((await get(viewer)).json().effective.spoolChangeMaxS).toBe(60);
      await put(viewer, 'mine', { spoolChangeMaxS: null });
    });
  });

  it('has no wait for the shift-end answer', async () => {
    const response = await put(admin, 'farm', { shiftEndWaitMin: 15 });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('unknown_setting');
  });

  describe('the clearing time range', () => {
    it('refuses a farm shortest time above the farm longest', async () => {
      const response = await put(admin, 'farm', { clearMinS: 120 });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('clearing_range_inverted');
      expect((await get(admin)).json().farm.clearMinS).toBe(15);
      expect((await put(admin, 'farm', { clearMinS: 120, clearMaxS: 150 })).statusCode).toBe(200);
    });

    it('refuses a personal range that is inverted over the farm values', async () => {
      const response = await put(viewer, 'mine', { clearMaxS: 60 });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('clearing_range_inverted');
      expect((await get(viewer)).json().mine.clearMaxS).toBeUndefined();
    });

    it('accepts a farm change that inverts a person’s range, and the person’s value stands', async () => {
      expect((await put(viewer, 'mine', { clearMinS: 140 })).statusCode).toBe(200);
      const lowered = await put(admin, 'farm', { clearMinS: 15, clearMaxS: 90 });
      expect(lowered.statusCode).toBe(200);
      const settings = (await get(viewer)).json();
      expect(settings.farm).toMatchObject({ clearMinS: 15, clearMaxS: 90 });
      expect(settings.mine.clearMinS).toBe(140);
      expect(settings.effective).toMatchObject({ clearMinS: 140, clearMaxS: 140 });
    });

    it('does not check the range on a change that leaves it alone', async () => {
      const response = await put(viewer, 'mine', { visitToleranceMin: 25 });
      expect(response.statusCode).toBe(200);
      expect((await put(viewer, 'mine', { clearMinS: null })).statusCode).toBe(200);
    });
  });
});

describe('a public address the server environment sets', () => {
  let env: TestApp;
  let owner: string;

  beforeAll(async () => {
    env = await createTestApp({ publicUrl: 'https://farm.catfarm.example' });
    await env.createUser('whiskers', 'purr-purr', ['admin']);
    owner = await env.login('whiskers', 'purr-purr');
  });

  afterAll(async () => {
    await env?.close();
  });

  const read = (url: string) =>
    env.app.inject({ method: 'GET', url, cookies: { pb_session: owner } });

  it('is the farm value, and the answer says the environment sets it', async () => {
    const response = await read('/api/settings');
    expect(response.json()).toMatchObject({
      farm: { publicUrl: 'https://farm.catfarm.example' },
      effective: { publicUrl: 'https://farm.catfarm.example' },
      fromEnvironment: ['publicUrl'],
    });
  });

  it('gives the Google addresses with no farm setting stored', async () => {
    expect((await read('/api/settings/google')).json()).toMatchObject({
      redirectUrl: 'https://farm.catfarm.example/api/auth/google/callback',
      eventUrl: 'https://farm.catfarm.example/ext/google-chat/events',
    });
  });

  it('refuses a change of it and keeps the other changes out too', async () => {
    const response = await env.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: owner },
      payload: { publicUrl: 'https://other.catfarm.example', visitToleranceMin: 30 },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('set_by_environment');
    const after = (await read('/api/settings')).json();
    expect(after.farm).toMatchObject({
      publicUrl: 'https://farm.catfarm.example',
      visitToleranceMin: 20,
    });
  });
});
