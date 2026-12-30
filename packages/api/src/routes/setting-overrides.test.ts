import { PRINTER_SETTING_KEYS, rectangleBed, SETTINGS } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let admin: string;
let viewer: string;
let modelId: string;
let profileId: string;
let printerId: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  modelId = (
    await t.models.createModel({
      vendor: 'Whiskers Works',
      name: 'Mittens 220',
      bed: { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 },
    })
  ).id;
  const profile = await t.models.createProfile({ modelId, name: 'Mittens 0.4' });
  profileId = profile.id;
  // Nothing listens on the discard port, so the printer stays offline and no real printer is asked.
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/printers',
    cookies: { pb_session: admin },
    payload: {
      name: 'Pumpkin',
      baseUrl: 'http://127.0.0.1:9',
      apiKey: null,
      profileId: profile.id,
    },
  });
  expect(created.statusCode).toBe(201);
  printerId = created.json().id;
});

afterAll(async () => {
  await t?.close();
});

function request(
  session: string,
  method: 'GET' | 'PUT' | 'POST' | 'PATCH',
  url: string,
  payload?: object,
) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
}

/** The bed level and camera light settings while nothing sets them: the farm default applies everywhere. */
const BED_DEFAULTS = {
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
  lightAuto: 'off',
  lightIdleMin: 5,
  lightOnDelayS: 2,
  lightOffGraceS: 10,
  lightControl: 'manager',
  lightBrightnessPct: 100,
  lightColour: '#ffffff',
};
const BED_AT_FARM_DEFAULTS = {
  model: Object.fromEntries(
    Object.entries(BED_DEFAULTS).map(([key, value]) => [
      key,
      { value, from: 'farm', farm: value, model: null },
    ]),
  ),
  profile: Object.fromEntries(
    Object.entries(BED_DEFAULTS).map(([key, value]) => [
      key,
      { value, from: 'farm', farm: value, model: null, profile: null },
    ]),
  ),
  printer: Object.fromEntries(
    Object.entries(BED_DEFAULTS).map(([key, value]) => [
      key,
      { value, from: 'farm', farm: value, model: null, profile: null, printer: null },
    ]),
  ),
};

const printerUrl = () => `/api/printers/${printerId}/settings`;
const modelUrl = () => `/api/printer-models/${modelId}/settings`;
const profileUrl = () => `/api/printer-profiles/${profileId}/settings`;

/** The service file settings, which every level answers with the farm's defaults until set. */
const SERVICE_FARM_VALUES = {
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
} as const;

/** What a level answers for them while nothing is set at it or above the farm. */
function serviceAtFarm(levels: readonly string[]) {
  return Object.fromEntries(
    Object.entries(SERVICE_FARM_VALUES).map(([key, farm]) => [
      key,
      { value: farm, from: 'farm', farm, ...Object.fromEntries(levels.map((l) => [l, null])) },
    ]),
  );
}

describe('model, profile and printer setting overrides', () => {
  it('shows the farm values while nothing overrides them', async () => {
    const response = await request(viewer, 'GET', printerUrl());
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      hostTemperatureLimitC: {
        value: 80,
        from: 'farm',
        farm: 80,
        model: null,
        profile: null,
        printer: null,
      },
      mcuTemperatureLimitC: {
        value: 80,
        from: 'farm',
        farm: 80,
        model: null,
        profile: null,
        printer: null,
      },
      coolingMin: { value: 0, from: 'farm', farm: 0, model: null, profile: null, printer: null },
      offlineNotifyMin: {
        value: 5,
        from: 'farm',
        farm: 5,
        model: null,
        profile: null,
        printer: null,
      },
      linkLossIdleS: {
        value: 60,
        from: 'farm',
        farm: 60,
        model: null,
        profile: null,
        printer: null,
      },
      linkLossPrintingMin: {
        value: 10,
        from: 'farm',
        farm: 10,
        model: null,
        profile: null,
        printer: null,
      },
      leftOnWarnMin: {
        value: 30,
        from: 'farm',
        farm: 30,
        model: null,
        profile: null,
        printer: null,
      },
      pausedHotNozzle: {
        value: 'warn',
        from: 'farm',
        farm: 'warn',
        model: null,
        profile: null,
        printer: null,
      },
      visitNozzleHeat: {
        value: 'off',
        from: 'farm',
        farm: 'off',
        model: null,
        profile: null,
        printer: null,
      },
      cameraAccess: {
        value: 'server',
        from: 'farm',
        farm: 'server',
        location: null,
        model: null,
        profile: null,
        printer: null,
      },
      printerFileNamesUtf8: {
        value: 'on',
        from: 'farm',
        farm: 'on',
        model: null,
        profile: null,
        printer: null,
      },
      homeWhileHeating: {
        value: 'off',
        from: 'farm',
        farm: 'off',
        model: null,
        profile: null,
        printer: null,
      },
      runoutExtraMm: {
        value: 0,
        from: 'farm',
        farm: 0,
        model: null,
        profile: null,
        printer: null,
      },
      quirkBoardFan: {
        value: 'off',
        from: 'farm',
        farm: 'off',
        model: null,
        profile: null,
        printer: null,
      },
      quirkScreenPrepares: {
        value: 'off',
        from: 'farm',
        farm: 'off',
        model: null,
        profile: null,
        printer: null,
      },
      klipperConfigText: {
        value: '',
        from: 'farm',
        farm: '',
        model: null,
        profile: null,
        printer: null,
      },
      printerPathPrefix: {
        value: '',
        from: 'farm',
        farm: '',
        model: null,
        profile: null,
        printer: null,
      },
      printerKeepFreeMiB: {
        value: 0,
        from: 'farm',
        farm: 0,
        model: null,
        profile: null,
        printer: null,
      },
      printerKeepFreePct: {
        value: 0,
        from: 'farm',
        farm: 0,
        model: null,
        profile: null,
        printer: null,
      },
      printerDeleteOthersFiles: {
        value: 'off',
        from: 'farm',
        farm: 'off',
        model: null,
        profile: null,
        printer: null,
      },
      preheatMin: {
        value: 10,
        from: 'farm',
        farm: 10,
        model: null,
        profile: null,
        printer: null,
      },
      startMeshMin: { value: 3, from: 'farm', farm: 3, model: null, profile: null, printer: null },
      startCost: { value: 1, from: 'farm', farm: 1, model: null, profile: null, printer: null },
      ...serviceAtFarm(['model', 'profile', 'printer']),
      ...BED_AT_FARM_DEFAULTS.printer,
    });
    expect((await request(viewer, 'GET', profileUrl())).json()).toEqual({
      hostTemperatureLimitC: { value: 80, from: 'farm', farm: 80, model: null, profile: null },
      mcuTemperatureLimitC: { value: 80, from: 'farm', farm: 80, model: null, profile: null },
      coolingMin: { value: 0, from: 'farm', farm: 0, model: null, profile: null },
      offlineNotifyMin: { value: 5, from: 'farm', farm: 5, model: null, profile: null },
      linkLossIdleS: { value: 60, from: 'farm', farm: 60, model: null, profile: null },
      linkLossPrintingMin: { value: 10, from: 'farm', farm: 10, model: null, profile: null },
      leftOnWarnMin: { value: 30, from: 'farm', farm: 30, model: null, profile: null },
      pausedHotNozzle: { value: 'warn', from: 'farm', farm: 'warn', model: null, profile: null },
      visitNozzleHeat: { value: 'off', from: 'farm', farm: 'off', model: null, profile: null },
      preheatMin: { value: 10, from: 'farm', farm: 10, model: null, profile: null },
      startMeshMin: { value: 3, from: 'farm', farm: 3, model: null, profile: null },
      homeWhileHeating: { value: 'off', from: 'farm', farm: 'off', model: null, profile: null },
      runoutExtraMm: { value: 0, from: 'farm', farm: 0, model: null, profile: null },
      quirkBoardFan: { value: 'off', from: 'farm', farm: 'off', model: null, profile: null },
      quirkScreenPrepares: { value: 'off', from: 'farm', farm: 'off', model: null, profile: null },
      klipperConfigText: { value: '', from: 'farm', farm: '', model: null, profile: null },
      startCost: { value: 1, from: 'farm', farm: 1, model: null, profile: null },
      printerFileNamesUtf8: { value: 'on', from: 'farm', farm: 'on', model: null, profile: null },
      printerPathPrefix: { value: '', from: 'farm', farm: '', model: null, profile: null },
      printerKeepFreeMiB: { value: 0, from: 'farm', farm: 0, model: null, profile: null },
      printerKeepFreePct: { value: 0, from: 'farm', farm: 0, model: null, profile: null },
      printerDeleteOthersFiles: {
        value: 'off',
        from: 'farm',
        farm: 'off',
        model: null,
        profile: null,
      },
      ...serviceAtFarm(['model', 'profile']),
      ...BED_AT_FARM_DEFAULTS.profile,
      cameraAccess: { value: 'server', from: 'farm', farm: 'server', model: null, profile: null },
    });
    expect((await request(viewer, 'GET', modelUrl())).json()).toEqual({
      hostTemperatureLimitC: { value: 80, from: 'farm', farm: 80, model: null },
      mcuTemperatureLimitC: { value: 80, from: 'farm', farm: 80, model: null },
      coolingMin: { value: 0, from: 'farm', farm: 0, model: null },
      offlineNotifyMin: { value: 5, from: 'farm', farm: 5, model: null },
      linkLossIdleS: { value: 60, from: 'farm', farm: 60, model: null },
      linkLossPrintingMin: { value: 10, from: 'farm', farm: 10, model: null },
      leftOnWarnMin: { value: 30, from: 'farm', farm: 30, model: null },
      pausedHotNozzle: { value: 'warn', from: 'farm', farm: 'warn', model: null },
      visitNozzleHeat: { value: 'off', from: 'farm', farm: 'off', model: null },
      preheatMin: { value: 10, from: 'farm', farm: 10, model: null },
      startMeshMin: { value: 3, from: 'farm', farm: 3, model: null },
      homeWhileHeating: { value: 'off', from: 'farm', farm: 'off', model: null },
      runoutExtraMm: { value: 0, from: 'farm', farm: 0, model: null },
      quirkBoardFan: { value: 'off', from: 'farm', farm: 'off', model: null },
      quirkScreenPrepares: { value: 'off', from: 'farm', farm: 'off', model: null },
      klipperConfigText: { value: '', from: 'farm', farm: '', model: null },
      startCost: { value: 1, from: 'farm', farm: 1, model: null },
      printerFileNamesUtf8: { value: 'on', from: 'farm', farm: 'on', model: null },
      printerPathPrefix: { value: '', from: 'farm', farm: '', model: null },
      printerKeepFreeMiB: { value: 0, from: 'farm', farm: 0, model: null },
      printerKeepFreePct: { value: 0, from: 'farm', farm: 0, model: null },
      printerDeleteOthersFiles: { value: 'off', from: 'farm', farm: 'off', model: null },
      ...serviceAtFarm(['model']),
      ...BED_AT_FARM_DEFAULTS.model,
      cameraAccess: { value: 'server', from: 'farm', farm: 'server', model: null },
    });
  });

  it('carries every catalog setting at each level', async () => {
    const answer = (await request(viewer, 'GET', printerUrl())).json();
    const printerKeys = PRINTER_SETTING_KEYS.filter((key) =>
      SETTINGS[key].scopes.includes('printer'),
    );
    expect(Object.keys(answer).sort()).toEqual([...printerKeys].sort());
  });

  it('holds a decimal setting at the model and the printer, and clears it', async () => {
    expect((await request(viewer, 'GET', printerUrl())).json().bedLimitMm).toEqual({
      value: 0.5,
      from: 'farm',
      farm: 0.5,
      model: null,
      profile: null,
      printer: null,
    });
    const onModel = await request(admin, 'PUT', modelUrl(), { bedLimitMm: 0.3 });
    expect(onModel.statusCode).toBe(200);
    expect(onModel.json().bedLimitMm).toEqual({ value: 0.3, from: 'model', farm: 0.5, model: 0.3 });
    expect((await request(viewer, 'GET', printerUrl())).json().bedLimitMm).toMatchObject({
      value: 0.3,
      from: 'model',
    });
    const own = await request(admin, 'PUT', printerUrl(), { bedLimitMm: 0.2 });
    expect(own.json().bedLimitMm).toEqual({
      value: 0.2,
      from: 'printer',
      farm: 0.5,
      model: 0.3,
      profile: null,
      printer: 0.2,
    });
    const cleared = await request(admin, 'PUT', printerUrl(), { bedLimitMm: null });
    expect(cleared.json().bedLimitMm).toMatchObject({ value: 0.3, from: 'model', printer: null });
    const modelCleared = await request(admin, 'PUT', modelUrl(), { bedLimitMm: null });
    expect(modelCleared.json().bedLimitMm).toEqual({
      value: 0.5,
      from: 'farm',
      farm: 0.5,
      model: null,
    });
  });

  it('holds a choice, a count and a command at a printer', async () => {
    const set = await request(admin, 'PUT', printerUrl(), {
      bedCheck: 'on',
      bedIntervalDays: 3,
      bedCommand: 'BED_MESH_CALIBRATE PROFILE=plastic_barrel METHOD=automatic',
    });
    expect(set.json()).toMatchObject({
      bedCheck: { value: 'on', from: 'printer', farm: 'off', printer: 'on' },
      bedIntervalDays: { value: 3, from: 'printer', farm: 7, printer: 3 },
      bedCommand: {
        value: 'BED_MESH_CALIBRATE PROFILE=plastic_barrel METHOD=automatic',
        from: 'printer',
      },
    });
    const cleared = await request(admin, 'PUT', printerUrl(), {
      bedCheck: null,
      bedIntervalDays: null,
      bedCommand: null,
    });
    expect(cleared.json()).toMatchObject({
      bedCheck: { from: 'farm', printer: null },
      bedIntervalDays: { from: 'farm', printer: null },
      bedCommand: { from: 'farm', printer: null },
    });
  });

  it('holds a macro binding and a macro allow-list at a model and a printer', async () => {
    const binding = { command: 'FILAMENT_IN', tempParam: 'EXTRUDER_TEMP', toolParam: 'TOOL' };
    const model = await request(admin, 'PUT', modelUrl(), {
      loadFilamentMacro: binding,
      allowedMacros: ['PURR_CLEAN_NOZZLE', 'WHISKER_WIPE'],
    });
    expect(model.statusCode).toBe(200);
    const printer = await request(admin, 'PUT', printerUrl(), { allowedMacros: ['MEOW'] });
    expect(printer.json()).toMatchObject({
      loadFilamentMacro: { value: binding, from: 'model', farm: null },
      allowedMacros: { value: ['MEOW'], from: 'printer', printer: ['MEOW'] },
    });
    const refused = await request(admin, 'PUT', printerUrl(), {
      loadFilamentMacro: { command: 'SAVE_CONFIG' },
    });
    expect(refused.statusCode).toBe(400);
    await request(admin, 'PUT', modelUrl(), { loadFilamentMacro: null, allowedMacros: null });
    await request(admin, 'PUT', printerUrl(), { allowedMacros: null });
  });

  it('follows a new farm value of a bed setting', async () => {
    const farm = await request(admin, 'PUT', '/api/settings/farm', { bedLimitMm: 0.4 });
    expect(farm.statusCode).toBe(200);
    expect(farm.json().farm.bedLimitMm).toBe(0.4);
    expect((await request(viewer, 'GET', modelUrl())).json().bedLimitMm).toEqual({
      value: 0.4,
      from: 'farm',
      farm: 0.4,
      model: null,
    });
    await request(admin, 'PUT', '/api/settings/farm', { bedLimitMm: 0.5 });
  });

  it('cools every printer of a model for the model’s time', async () => {
    const response = await request(admin, 'PUT', modelUrl(), { coolingMin: 30 });
    expect(response.statusCode).toBe(200);
    expect(response.json().coolingMin).toEqual({ value: 30, from: 'model', farm: 0, model: 30 });
    expect((await request(viewer, 'GET', printerUrl())).json().coolingMin).toEqual({
      value: 30,
      from: 'model',
      farm: 0,
      model: 30,
      profile: null,
      printer: null,
    });
    expect(t.farm.view(printerId)?.coolingS).toBe(1800);
  });

  it('a printer holds its model’s start cost unless it has its own', async () => {
    const source = await request(admin, 'POST', '/api/power-sources', {
      locationId: (await t.locations.default()).id,
      name: 'Shelf circuit',
      capacity: 4,
    });
    await request(admin, 'PATCH', `/api/printers/${printerId}`, {
      powerSourceId: source.json().id,
    });
    expect(t.farm.view(printerId)?.power?.cost).toBe(1);
    expect((await request(admin, 'PUT', modelUrl(), { startCost: 2 })).statusCode).toBe(200);
    expect(t.farm.view(printerId)?.power?.cost).toBe(2);
    const own = await request(admin, 'PUT', printerUrl(), { startCost: 3 });
    expect(own.json().startCost).toMatchObject({ value: 3, from: 'printer', model: 2 });
    expect(t.farm.view(printerId)?.power?.cost).toBe(3);
    await request(admin, 'PUT', printerUrl(), { startCost: null });
    await request(admin, 'PUT', modelUrl(), { startCost: null });
    await request(admin, 'PATCH', `/api/printers/${printerId}`, { powerSourceId: null });
  });

  it('a model has its own pre-heat and start mesh times', async () => {
    const set = await request(admin, 'PUT', modelUrl(), { preheatMin: 15, startMeshMin: 5 });
    expect(set.statusCode).toBe(200);
    expect(set.json().preheatMin).toMatchObject({ value: 15, from: 'model' });
    expect((await request(viewer, 'GET', printerUrl())).json().startMeshMin).toMatchObject({
      value: 5,
      from: 'model',
    });
    await request(admin, 'PUT', modelUrl(), { preheatMin: null, startMeshMin: null });
  });

  it('sets a temperature limit for a printer, within sensible temperatures', async () => {
    const set = await request(admin, 'PUT', printerUrl(), { mcuTemperatureLimitC: 65 });
    expect(set.statusCode).toBe(200);
    expect(set.json().mcuTemperatureLimitC).toEqual({
      value: 65,
      from: 'printer',
      farm: 80,
      model: null,
      profile: null,
      printer: 65,
    });
    const tooLow = await request(admin, 'PUT', printerUrl(), { mcuTemperatureLimitC: 39 });
    expect(tooLow.statusCode).toBe(400);
  });

  it('takes a profile’s value over its model’s, for the printers of that profile', async () => {
    const set = await request(admin, 'PUT', profileUrl(), { coolingMin: 45, bedLimitMm: 0.25 });
    expect(set.statusCode).toBe(200);
    expect(set.json().coolingMin).toEqual({
      value: 45,
      from: 'profile',
      farm: 0,
      model: 30,
      profile: 45,
    });
    expect(set.json().offlineNotifyMin).toMatchObject({ from: 'farm', profile: null });
    expect((await request(viewer, 'GET', printerUrl())).json().coolingMin).toEqual({
      value: 45,
      from: 'profile',
      farm: 0,
      model: 30,
      profile: 45,
      printer: null,
    });
    expect(t.farm.view(printerId)?.coolingS).toBe(2700);
    expect((await request(viewer, 'GET', modelUrl())).json().coolingMin).toMatchObject({
      value: 30,
      from: 'model',
    });
  });

  it('takes the printer’s value over the profile’s and the model’s', async () => {
    const own = await request(admin, 'PUT', printerUrl(), { bedLimitMm: 0.2 });
    expect(own.json().bedLimitMm).toMatchObject({
      value: 0.2,
      from: 'printer',
      model: null,
      profile: 0.25,
      printer: 0.2,
    });
    await request(admin, 'PUT', printerUrl(), { bedLimitMm: null });
  });

  it('clears a profile’s value with null, so the model’s applies again', async () => {
    const cleared = await request(admin, 'PUT', profileUrl(), {
      coolingMin: null,
      bedLimitMm: null,
    });
    expect(cleared.json().coolingMin).toEqual({
      value: 30,
      from: 'model',
      farm: 0,
      model: 30,
      profile: null,
    });
    expect(cleared.json().bedLimitMm).toMatchObject({ from: 'farm', profile: null });
    expect(t.farm.view(printerId)?.coolingS).toBe(1800);
  });

  it('shows no profile value for a printer without a profile', async () => {
    const created = await request(admin, 'POST', '/api/printers', {
      name: 'Luna',
      baseUrl: 'http://127.0.0.1:9',
      apiKey: null,
    });
    expect(created.statusCode).toBe(201);
    const answer = await request(viewer, 'GET', `/api/printers/${created.json().id}/settings`);
    expect(answer.json().coolingMin).toMatchObject({ from: 'farm', model: null, profile: null });
  });

  it('takes the printer’s own value over the model’s, until it is cleared', async () => {
    const set = await request(admin, 'PUT', printerUrl(), { coolingMin: 5, offlineNotifyMin: 1 });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({
      coolingMin: { value: 5, from: 'printer', farm: 0, model: 30, profile: null, printer: 5 },
      offlineNotifyMin: {
        value: 1,
        from: 'printer',
        farm: 5,
        model: null,
        profile: null,
        printer: 1,
      },
    });
    expect(t.farm.view(printerId)?.coolingS).toBe(300);

    const cleared = await request(admin, 'PUT', printerUrl(), { coolingMin: null });
    expect(cleared.json().coolingMin).toMatchObject({ value: 30, from: 'model', printer: null });
    expect(cleared.json().offlineNotifyMin).toMatchObject({ value: 1, from: 'printer' });
    expect(t.farm.view(printerId)?.coolingS).toBe(1800);
  });

  it('follows a new farm value where nothing overrides it', async () => {
    const farm = await request(admin, 'PUT', '/api/settings/farm', { offlineNotifyMin: 10 });
    expect(farm.statusCode).toBe(200);
    expect((await request(viewer, 'GET', modelUrl())).json().offlineNotifyMin).toEqual({
      value: 10,
      from: 'farm',
      farm: 10,
      model: null,
    });
  });

  it('lets only printers.manage change overrides', async () => {
    expect((await request(viewer, 'PUT', printerUrl(), { coolingMin: 1 })).statusCode).toBe(403);
    expect((await request(viewer, 'PUT', modelUrl(), { coolingMin: 1 })).statusCode).toBe(403);
    expect((await request(viewer, 'PUT', profileUrl(), { coolingMin: 1 })).statusCode).toBe(403);
  });

  it.each([
    ['a cooling time over 120 minutes', { coolingMin: 121 }, 'invalid_request'],
    ['a negative offline delay', { offlineNotifyMin: -1 }, 'invalid_request'],
    ['an offline delay over 240 minutes', { offlineNotifyMin: 241 }, 'invalid_request'],
    ['a setting a printer cannot override', { language: 'uk' }, 'not_overridable_setting'],
    ['an unknown setting', { catnipLevel: 11 }, 'unknown_setting'],
    ['a limit under the smallest', { bedLimitMm: 0.001 }, 'invalid_setting'],
    ['a limit that is no multiple of the step', { bedLimitMm: 0.123 }, 'invalid_setting'],
    ['a command that writes the configuration', { bedCommand: 'SAVE_CONFIG' }, 'invalid_setting'],
    ['an unknown choice', { bedCheck: 'maybe' }, 'invalid_request'],
    ['a count over the maximum', { bedIntervalDays: 91 }, 'invalid_request'],
  ] as const)('refuses %s', async (_, payload, code) => {
    for (const url of [printerUrl(), modelUrl(), profileUrl()]) {
      const response = await request(admin, 'PUT', url, payload);
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe(code);
    }
  });

  it('answers 404 for an unknown printer, model or profile', async () => {
    const unknown = '00000000-0000-4000-8000-000000000000';
    for (const url of [
      `/api/printers/${unknown}/settings`,
      `/api/printer-models/${unknown}/settings`,
      `/api/printer-profiles/${unknown}/settings`,
    ]) {
      expect((await request(viewer, 'GET', url)).statusCode).toBe(404);
      expect((await request(admin, 'PUT', url, { coolingMin: 1 })).statusCode).toBe(404);
    }
  });
});

describe('location and place values', () => {
  let locationId: string;
  let placeId: string;

  beforeAll(async () => {
    locationId = (await t.locations.default()).id;
    placeId = (await t.places.create({ name: 'Cat tree', kind: 'rack', rows: 1, columns: 2 })).id;
  });

  it('shows the settings a location and a place may hold', async () => {
    const location = await request(viewer, 'GET', `/api/settings/location/${locationId}`);
    expect(location.statusCode).toBe(200);
    expect(location.json()).toEqual({
      chooseTogetherMin: { value: 10, from: 'farm', farm: 10, location: null },
      groupPick: {
        value: 'missing_part',
        from: 'farm',
        farm: 'missing_part',
        location: null,
      },
      cameraAccess: { value: 'server', from: 'farm', farm: 'server', location: null },
      spoolRunoutNotice: { value: 'visit', from: 'farm', farm: 'visit', location: null },
      spoolRunoutAway: { value: 'farewell', from: 'farm', farm: 'farewell', location: null },
    });
    const place = await request(viewer, 'GET', `/api/settings/place/${placeId}`);
    expect(place.statusCode).toBe(200);
    expect(place.json()).toEqual({});
  });

  it('holds how long a cleared printer of a location waits for its visit', async () => {
    const url = `/api/settings/location/${locationId}`;
    const set = await request(admin, 'PUT', url, { chooseTogetherMin: 3 });
    expect(set.statusCode).toBe(200);
    expect(set.json().chooseTogetherMin).toEqual({
      value: 3,
      from: 'location',
      farm: 10,
      location: 3,
    });
    expect((await request(admin, 'PUT', url, { chooseTogetherMin: null })).statusCode).toBe(200);
  });

  it('gives the printers of a location its camera access, under the printer’s own', async () => {
    const url = `/api/settings/location/${locationId}`;
    expect((await request(admin, 'PUT', url, { cameraAccess: 'direct' })).statusCode).toBe(200);
    expect(t.farm.view(printerId)?.cameraAccess).toBe('direct');
    expect(
      (await request(admin, 'PUT', printerUrl(), { cameraAccess: 'server' })).json().cameraAccess,
    ).toEqual({
      value: 'server',
      from: 'printer',
      farm: 'server',
      location: 'direct',
      model: null,
      profile: null,
      printer: 'server',
    });
    expect(t.farm.view(printerId)?.cameraAccess).toBe('server');
    await request(admin, 'PUT', printerUrl(), { cameraAccess: null });
    await request(admin, 'PUT', url, { cameraAccess: null });
    expect(t.farm.view(printerId)?.cameraAccess).toBe('server');
  });

  it('refuses a catalog setting at a location or a place', async () => {
    for (const url of [`/api/settings/location/${locationId}`, `/api/settings/place/${placeId}`]) {
      const response = await request(admin, 'PUT', url, { coolingMin: 1 });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('not_overridable_setting');
    }
  });

  it('lets either locations.manage or settings.manage change a location', async () => {
    await t.accounts.createRole('cattery_keeper', {
      labels: { en: 'Cattery keeper' },
      permissions: ['printers.view', 'locations.manage'],
    });
    await t.accounts.createRole('settings_cat', {
      labels: { en: 'Settings cat' },
      permissions: ['printers.view', 'settings.manage'],
    });
    await t.createUser('barsik', 'barsik-pass', ['cattery_keeper']);
    await t.createUser('murka', 'murka-pass', ['settings_cat']);
    const url = `/api/settings/location/${locationId}`;
    for (const session of [
      await t.login('barsik', 'barsik-pass'),
      await t.login('murka', 'murka-pass'),
    ]) {
      expect((await request(session, 'PUT', url, {})).statusCode).toBe(200);
    }
  });

  it('lets settings.manage change a location and printers.manage a place', async () => {
    expect(
      (await request(viewer, 'PUT', `/api/settings/location/${locationId}`, {})).statusCode,
    ).toBe(403);
    expect((await request(viewer, 'PUT', `/api/settings/place/${placeId}`, {})).statusCode).toBe(
      403,
    );
    expect(
      (await request(admin, 'PUT', `/api/settings/location/${locationId}`, {})).statusCode,
    ).toBe(200);
    expect((await request(admin, 'PUT', `/api/settings/place/${placeId}`, {})).statusCode).toBe(
      200,
    );
  });

  it('a queue takes its own value, then its location’s, then the farm’s', async () => {
    const queues = await t.queues.list({ kind: 'location', id: locationId });
    const idOf = (preset: string) => queues.find((queue) => queue.preset === preset)?.id ?? '';
    const day = `/api/settings/queue/${idOf('day')}`;
    const night = `/api/settings/queue/${idOf('night')}`;
    const pickOf = async (url: string) => (await request(viewer, 'GET', url)).json();
    expect(await pickOf(day)).toEqual({
      groupPick: {
        value: 'missing_part',
        from: 'farm',
        farm: 'missing_part',
        location: null,
        queue: null,
      },
    });
    expect((await pickOf(night)).groupPick).toMatchObject({ value: 'least_idle', from: 'queue' });

    const place = `/api/settings/location/${locationId}`;
    await request(admin, 'PUT', place, { groupPick: 'least_idle' });
    expect((await pickOf(day)).groupPick).toMatchObject({ value: 'least_idle', from: 'location' });
    const changed: string[] = [];
    t.hooks.queueChanged.tap('test', ({ queueId }) => void changed.push(queueId));
    const set = await request(admin, 'PUT', day, { groupPick: 'missing_part' });
    expect(set.statusCode).toBe(200);
    expect(set.json().groupPick).toEqual({
      value: 'missing_part',
      from: 'queue',
      farm: 'missing_part',
      location: 'least_idle',
      queue: 'missing_part',
    });
    expect(changed).toEqual([idOf('day')]);
    const cleared = await request(admin, 'PUT', day, { groupPick: null });
    expect(cleared.json().groupPick).toMatchObject({
      value: 'least_idle',
      from: 'location',
      queue: null,
    });
    await request(admin, 'PUT', place, { groupPick: null });
  });

  it('a printer’s own queue takes the value of the printer’s location', async () => {
    const own = await t.queues.create({ kind: 'printer', id: printerId }, { name: 'Trials' });
    const place = `/api/settings/location/${locationId}`;
    await request(admin, 'PUT', place, { groupPick: 'least_idle' });
    const answer = await request(viewer, 'GET', `/api/settings/queue/${own.id}`);
    expect(answer.json().groupPick).toMatchObject({ value: 'least_idle', from: 'location' });
    await request(admin, 'PUT', place, { groupPick: null });
  });

  it('whoever may change a queue may change its settings, and nobody those of Manual', async () => {
    const queues = await t.queues.list({ kind: 'location', id: locationId });
    const day = queues.find((queue) => queue.preset === 'day')?.id;
    const manual = queues.find((queue) => queue.preset === 'manual')?.id;
    const own = await t.queues.create({ kind: 'printer', id: printerId }, { name: 'Naps' });
    await t.accounts.createRole('starter_cat', {
      labels: { en: 'Starter cat' },
      permissions: ['queues.view', 'prints.start'],
    });
    await t.createUser('ryzhyk', 'ryzhyk-pass', ['starter_cat']);
    const starter = await t.login('ryzhyk', 'ryzhyk-pass');
    const put = async (session: string, id: string | undefined) => {
      const answer = await request(session, 'PUT', `/api/settings/queue/${id}`, {
        groupPick: 'least_idle',
      });
      return [answer.statusCode, answer.json().code];
    };
    expect(await put(viewer, day)).toEqual([403, 'missing_permission']);
    expect(await put(starter, day)).toEqual([403, 'missing_permission']);
    expect(await put(starter, own.id)).toEqual([200, undefined]);
    expect(await put(admin, manual)).toEqual([409, 'manual_fixed']);
  });

  it('refuses any other setting at a queue', async () => {
    const [queue] = await t.queues.list({ kind: 'location', id: locationId });
    const answer = await request(admin, 'PUT', `/api/settings/queue/${queue?.id}`, {
      chooseTogetherMin: 1,
    });
    expect(answer.statusCode).toBe(400);
    expect(answer.json().code).toBe('not_overridable_setting');
  });

  it('answers 404 for an unknown location, place or queue', async () => {
    const unknown = '00000000-0000-4000-8000-000000000000';
    for (const kind of ['location', 'place', 'queue']) {
      const url = `/api/settings/${kind}/${unknown}`;
      expect((await request(viewer, 'GET', url)).statusCode).toBe(404);
      expect((await request(admin, 'PUT', url, {})).statusCode).toBe(404);
    }
  });

  it('lets only printers.klipper_config change the own Klipper text, at every level', async () => {
    await t.accounts.createRole('printer_keeper', {
      labels: { en: 'Printer keeper' },
      permissions: ['printers.view', 'printers.manage'],
    });
    await t.createUser('ginger', 'ginger-pass', ['printer_keeper']);
    const keeper = await t.login('ginger', 'ginger-pass');
    const text = '[fan_feedback]\nprint_delay_time: 1\n';
    for (const url of [
      `/api/printer-models/${modelId}/settings`,
      `/api/printer-profiles/${profileId}/settings`,
      `/api/printers/${printerId}/settings`,
    ]) {
      const refused = await request(keeper, 'PUT', url, { klipperConfigText: text });
      expect(refused.statusCode).toBe(403);
      expect(refused.json().code).toBe('missing_permission');
      expect((await request(keeper, 'PUT', url, { klipperConfigText: null })).statusCode).toBe(403);
      // Quirks stay under printers.manage.
      expect((await request(keeper, 'PUT', url, { quirkBoardFan: 'on' })).statusCode).toBe(200);
      const stored = await request(admin, 'PUT', url, { klipperConfigText: text });
      expect(stored.statusCode).toBe(200);
      expect(stored.json().klipperConfigText.value).toBe(text);
      await request(admin, 'PUT', url, { klipperConfigText: null, quirkBoardFan: null });
    }
  });

  it('refuses own Klipper text the farm cannot take, and says why', async () => {
    const response = await request(admin, 'PUT', `/api/printers/${printerId}/settings`, {
      klipperConfigText: '[fan]\npin: PB2\n[include laser-mouse.cfg]\n',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: 'invalid_setting',
      error: 'Invalid value for klipperConfigText: line 3 is an [include] section',
    });
  });
});
