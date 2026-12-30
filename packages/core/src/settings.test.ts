import { describe, expect, expectTypeOf, it } from 'vitest';
import { DEFAULT_MEASUREMENT_COMMAND, parseMeasurementCommand } from './bed-command.ts';
import { BED_SETTING_KEYS } from './bed-level-settings.ts';
import {
  clearingRangeInverted,
  DEFAULT_SETTINGS,
  DISPLAY_STYLES,
  effectiveSettings,
  FARM_TARGET,
  FILE_BACKENDS,
  isValidSetting,
  KIOSK_OWN_SETTING_KEYS,
  KIOSK_SETTING_KEYS,
  NO_OVERRIDES,
  PRINTER_SETTING_KEYS,
  type PrinterOverrides,
  readSettings,
  resolvePrinterSettings,
  resolveSetting,
  resolveSettings,
  SCHEDULER_MODES,
  SETTING_KEYS,
  SETTINGS,
  type SettingContext,
  type SettingKey,
  type SettingScope,
  type Settings,
  type SettingValues,
  settingDefinition,
  USER_SETTING_KEYS,
} from './settings.ts';

describe('printer control settings', () => {
  it('a macro binding names a command and at most a temperature and a tool parameter', () => {
    expect(isValidSetting('loadFilamentMacro', null)).toBe(true);
    expect(isValidSetting('loadFilamentMacro', { command: 'LOAD_FILAMENT' })).toBe(true);
    expect(
      isValidSetting('loadFilamentMacro', {
        command: 'FILAMENT_IN',
        tempParam: 'EXTRUDER_TEMP',
        toolParam: 'TOOL',
      }),
    ).toBe(true);
    for (const value of [
      { command: '' },
      { command: 'LOAD FILAMENT' },
      { command: 'FILAMENT_IN', tempParam: 'TEMP=5' },
      { command: 'FILAMENT_IN', speed: 'SPEED' },
      { command: 'FILAMENT_IN', tempParam: 'X', toolParam: 'X' },
      { command: 'SAVE_CONFIG' },
      'LOAD_FILAMENT',
      [],
    ]) {
      expect(isValidSetting('loadFilamentMacro', value), JSON.stringify(value)).toBe(false);
    }
  });

  it('the allow-list is a list of macro names, each once', () => {
    expect(isValidSetting('allowedMacros', [])).toBe(true);
    expect(isValidSetting('allowedMacros', ['PURR_CLEAN_NOZZLE', 'WHISKER_WIPE'])).toBe(true);
    expect(isValidSetting('allowedMacros', ['PURR', 'PURR'])).toBe(false);
    expect(isValidSetting('allowedMacros', ['G28 Z'])).toBe(false);
    expect(isValidSetting('allowedMacros', 'PURR')).toBe(false);
  });

  it('every control setting sits on the catalogue scale', () => {
    for (const key of [
      'loadFilamentMacro',
      'screwsTiltMacro',
      'screwsToleranceMm',
      'allowedMacros',
      'coldPullHotC',
      'coldPullColdC',
      'manualReminderMin',
    ] as const) {
      expect(SETTINGS[key].scopes).toEqual(['farm', 'model', 'profile', 'printer']);
    }
    expect(SETTINGS.manualReminderMin.default).toBe(30);
    expect(SETTINGS.coldPullHotC.default).toBe(250);
    expect(SETTINGS.coldPullColdC.default).toBe(90);
  });

  it('the screw tolerance is a decimal from 0.01 to 1 mm, 0.05 by default', () => {
    expect(SETTINGS.screwsToleranceMm.default).toBe(0.05);
    expect(isValidSetting('screwsToleranceMm', 0.01)).toBe(true);
    expect(isValidSetting('screwsToleranceMm', 0.12)).toBe(true);
    expect(isValidSetting('screwsToleranceMm', 1)).toBe(true);
    expect(isValidSetting('screwsToleranceMm', 0)).toBe(false);
    expect(isValidSetting('screwsToleranceMm', 1.5)).toBe(false);
    expect(isValidSetting('screwsTiltMacro', { command: 'PURR_SCREWS' })).toBe(true);
  });

  it('the screw settings resolve along the catalogue scale', () => {
    const values: SettingValues = {
      farm: { farm: { screwsToleranceMm: 0.1 } },
      model: { simba: { screwsToleranceMm: 0.03, screwsTiltMacro: { command: 'PURR_SCREWS' } } },
    };
    expect(
      resolveSetting(settingDefinition('screwsToleranceMm'), values, { model: 'simba' }).value,
    ).toBe(0.03);
    expect(resolveSetting(settingDefinition('screwsToleranceMm'), values, {}).value).toBe(0.1);
    expect(
      resolveSetting(settingDefinition('screwsTiltMacro'), values, { model: 'simba' }).value,
    ).toEqual({ command: 'PURR_SCREWS' });
  });

  it('a lower level replaces the whole allow-list', () => {
    const values: SettingValues = {
      farm: { farm: { allowedMacros: ['PURR', 'HISS'] } },
      model: { simba: { allowedMacros: ['MEOW'] } },
    };
    expect(
      resolveSetting(settingDefinition('allowedMacros'), values, { model: 'simba' }).value,
    ).toEqual(['MEOW']);
  });
});

describe('settings registry', () => {
  it('has a valid default for every setting', () => {
    for (const key of SETTING_KEYS) {
      expect(isValidSetting(key, DEFAULT_SETTINGS[key]), key).toBe(true);
    }
    expect(DEFAULT_SETTINGS).toEqual({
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
      kioskBackToOverviewMin: 2,
      kioskDisplayPlaces: 'all',
      kioskDisplayStyle: 'cards',
      kioskKeepAwake: 'on',
      kioskCameraLight: 'on',
      kioskScreenSaverMin: 5,
      kioskSessionDays: 14,
      kioskSize: '100',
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
      displayStyleComputer: 'cards',
      displayPlacesComputer: 'all',
      displaySortComputer: 'name:asc',
      displayStylePhone: 'cards',
      displayPlacesPhone: 'none',
      displaySortPhone: 'name:asc',
      attentionGroupOrder: ['check', 'clear', 'load_filament', 'paused', 'overrun'],
      animations: 'on',
      tabBadge: 'on',
      searchResults: 'sections',
      bedMeshView: '2d',
      wakeOnFailure: 'off',
      conditionColumns: 'state,warnings,bed,spool,rejects,failed,time',
      conditionSort: 'state:asc',
      walkButtonsComputer: 'beside',
      walkButtonsPhone: 'below',
      walkIntervalS: 10,
      walkLightAhead: 1,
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
      blockMarginPct: 5,
      blockMarginMin: 10,
      blockedPrintsCall: 'off',
      preheatMin: 10,
      startMeshMin: 3,
      homeWhileHeating: 'off',
      runoutExtraMm: 0,
      quirkBoardFan: 'off',
      quirkScreenPrepares: 'off',
      klipperConfigText: '',
      startCost: 1,
      dropInMin: 20,
      spoolChangeMaxS: 300,
      spoolTitle: 'filament',
      spoolShowVendor: 'on',
      spoolShowNumber: 'on',
      spoolShowComment: 'off',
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
      printerFileNamesUtf8: 'on',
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
      publicUrl: '',
      googleClientId: '',
      googleNewUsers: 'off',
      googleDomains: '',
    });
  });

  it('the public address is empty or an http(s) origin with an optional path, no trailing slash', () => {
    expect(SETTINGS.publicUrl.scopes).toEqual(['farm']);
    expect(DEFAULT_SETTINGS.publicUrl).toBe('');
    for (const good of [
      '',
      'https://farm.catfarm.example',
      'http://farm.catfarm.example:8080',
      'https://catfarm.example/farm',
      'https://catfarm.example/cats/farm',
      'http://192.168.1.20:18080',
    ]) {
      expect(isValidSetting('publicUrl', good), good).toBe(true);
    }
    for (const bad of [
      'https://farm.catfarm.example/',
      'https://catfarm.example/farm/',
      'farm.catfarm.example',
      'ftp://farm.catfarm.example',
      'https://',
      'https://farm.catfarm.example?cat=1',
      'https://farm.catfarm.example#top',
      'https://whiskers:purr@farm.catfarm.example',
      'https://farm catfarm.example',
      ' https://farm.catfarm.example',
      `https://${'a'.repeat(300)}.example`,
    ]) {
      expect(isValidSetting('publicUrl', bad), bad).toBe(false);
    }
  });

  it('the Google sign-in settings belong to the farm, off and empty by default', () => {
    for (const key of ['googleClientId', 'googleNewUsers', 'googleDomains'] as const) {
      expect(SETTINGS[key].scopes, key).toEqual(['farm']);
    }
    expect(DEFAULT_SETTINGS.googleNewUsers).toBe('off');
    expect(isValidSetting('googleNewUsers', 'on')).toBe(true);
    expect(isValidSetting('googleNewUsers', 'maybe')).toBe(false);
    expect(isValidSetting('googleClientId', '')).toBe(true);
    expect(isValidSetting('googleClientId', '1234-whiskers.apps.googleusercontent.com')).toBe(true);
    expect(isValidSetting('googleClientId', 'has spaces')).toBe(false);
    expect(isValidSetting('googleClientId', 'x'.repeat(201))).toBe(false);
  });

  it('the Google domains are lower-case domain names separated by commas', () => {
    for (const good of [
      '',
      'catfarm.example',
      'catfarm.example,kittens.example',
      'cat-farm.example',
    ]) {
      expect(isValidSetting('googleDomains', good), good).toBe(true);
    }
    for (const bad of [
      'CatFarm.example',
      'catfarm.example,',
      ',catfarm.example',
      'catfarm.example, kittens.example',
      'catfarm',
      '@catfarm.example',
      'catfarm.example,catfarm.example',
      '-cat.example',
      'cat..example',
    ]) {
      expect(isValidSetting('googleDomains', bad), bad).toBe(false);
    }
  });

  it('serviceThumbnails defaults to 32x32/PNG,300x300/PNG on every catalog level', () => {
    expect(DEFAULT_SETTINGS.serviceThumbnails).toBe('32x32/PNG,300x300/PNG');
    expect(SETTINGS.serviceThumbnails.scopes).toEqual(['farm', 'model', 'profile', 'printer']);
    expect(DEFAULT_SETTINGS.serviceThumbnailStyle).toBe('coloured');
    expect(SETTINGS.serviceThumbnailStyle.scopes).toEqual(['farm', 'model', 'profile', 'printer']);
    expect(isValidSetting('serviceThumbnailStyle', 'dark')).toBe(true);
    expect(isValidSetting('serviceThumbnailStyle', 'coloured')).toBe(true);
    expect(isValidSetting('serviceThumbnailStyle', 'light')).toBe(false);
  });

  it('checks the thumbnail list: WxH/FORMAT items, 1 to 1024 pixels a side', () => {
    for (const good of [
      '32x32/PNG',
      '32x32/PNG,300x300/PNG',
      '380x380/COLPIC,210x210/COLPIC',
      '1x1/QOI',
      '1024x1024/JPG',
      '300x200/png',
    ]) {
      expect(isValidSetting('serviceThumbnails', good), good).toBe(true);
    }
    for (const bad of [
      '',
      '32x32',
      '32x32/',
      '0x32/PNG',
      '32x0/PNG',
      '1025x32/PNG',
      '32x1025/PNG',
      '32x32/PNG,',
      ',32x32/PNG',
      '32x32/PNG,,64x64/PNG',
      '32 x 32/PNG',
      '-3x32/PNG',
      '32x32/PN G',
    ]) {
      expect(isValidSetting('serviceThumbnails', bad), bad).toBe(false);
    }
  });

  it('each service file switch defaults to on, on every catalog level', () => {
    for (const key of [
      'serviceFileCleared',
      'serviceFileAllRejected',
      'serviceFileSomeRejected',
      'serviceFileRepeat',
      'serviceFileSpoolReplaced',
      'serviceFileRepair',
      'serviceFileRepairAllRejected',
    ] as const) {
      expect(DEFAULT_SETTINGS[key], key).toBe('on');
      expect(SETTINGS[key].scopes, key).toEqual(['farm', 'model', 'profile', 'printer']);
      expect(isValidSetting(key, 'on'), key).toBe(true);
      expect(isValidSetting(key, 'maybe'), key).toBe(false);
    }
  });

  it('a repeat stops on a spool that may run short unless switched off, on every catalog level', () => {
    expect(DEFAULT_SETTINGS.repeatStopsOnShortSpool).toBe('on');
    expect(SETTINGS.repeatStopsOnShortSpool.scopes).toEqual([
      'farm',
      'model',
      'profile',
      'printer',
    ]);
    expect(isValidSetting('repeatStopsOnShortSpool', 'off')).toBe(true);
    expect(isValidSetting('repeatStopsOnShortSpool', 'maybe')).toBe(false);
  });

  it('keeps the configuration backup schedule and history for the farm', () => {
    expect(SETTINGS.configBackupIntervalH.scopes).toEqual(['farm']);
    expect(SETTINGS.configBackupKeepVersions.scopes).toEqual(['farm']);
    expect(isValidSetting('configBackupIntervalH', 0)).toBe(false);
    expect(isValidSetting('configBackupIntervalH', 1)).toBe(true);
    expect(isValidSetting('configBackupIntervalH', 168)).toBe(true);
    expect(isValidSetting('configBackupIntervalH', 169)).toBe(false);
    expect(isValidSetting('configBackupKeepVersions', 0)).toBe(false);
    expect(isValidSetting('configBackupKeepVersions', 1000)).toBe(true);
    expect(isValidSetting('configBackupKeepVersions', 1001)).toBe(false);
  });

  it('keeps the file storage choices and the free space reserve for the farm', () => {
    expect(FILE_BACKENDS).toEqual(['disk', 'database']);
    for (const key of ['fileBackendImage', 'fileBackendConfig', 'fileReserveMiB'] as const) {
      expect(SETTINGS[key].scopes, key).toEqual(['farm']);
    }
    expect(SETTINGS.fileBackendImage.default).toBe('disk');
    expect(SETTINGS.fileBackendConfig.default).toBe('database');
    expect(SETTINGS.fileReserveMiB.default).toBe(1024);
    expect(isValidSetting('fileBackendImage', 'database')).toBe(true);
    expect(isValidSetting('fileBackendConfig', 'disk')).toBe(true);
    expect(isValidSetting('fileBackendImage', 's3')).toBe(false);
    expect(isValidSetting('fileReserveMiB', -1)).toBe(false);
    expect(isValidSetting('fileReserveMiB', 0)).toBe(true);
    expect(isValidSetting('fileReserveMiB', 1048576)).toBe(true);
    expect(isValidSetting('fileReserveMiB', 1048577)).toBe(false);
    expect(isValidSetting('fileReserveMiB', 1.5)).toBe(false);
  });

  it('keeps the cooling time off by default and at most 2 hours', () => {
    expect(isValidSetting('coolingMin', -1)).toBe(false);
    expect(isValidSetting('coolingMin', 0)).toBe(true);
    expect(isValidSetting('coolingMin', 120)).toBe(true);
    expect(isValidSetting('coolingMin', 121)).toBe(false);
    expect(isValidSetting('offlineNotifyMin', 0)).toBe(true);
    expect(isValidSetting('offlineNotifyMin', 240)).toBe(true);
    expect(isValidSetting('offlineNotifyMin', 241)).toBe(false);
    expect(isValidSetting('leftOnWarnMin', 0)).toBe(true);
    expect(isValidSetting('leftOnWarnMin', 1440)).toBe(true);
    expect(isValidSetting('leftOnWarnMin', 1441)).toBe(false);
    expect(isValidSetting('leftOnWarnMin', -1)).toBe(false);
  });

  it('lets a lost link last up to an hour for an idle printer and a day for a printing one', () => {
    expect(isValidSetting('linkLossIdleS', -1)).toBe(false);
    expect(isValidSetting('linkLossIdleS', 0)).toBe(true);
    expect(isValidSetting('linkLossIdleS', 3600)).toBe(true);
    expect(isValidSetting('linkLossIdleS', 3601)).toBe(false);
    expect(isValidSetting('linkLossPrintingMin', -1)).toBe(false);
    expect(isValidSetting('linkLossPrintingMin', 0)).toBe(true);
    expect(isValidSetting('linkLossPrintingMin', 1440)).toBe(true);
    expect(isValidSetting('linkLossPrintingMin', 1441)).toBe(false);
    expect(SETTINGS.linkLossIdleS.scopes).toEqual(['farm', 'model', 'profile', 'printer']);
    expect(SETTINGS.linkLossPrintingMin.scopes).toEqual(['farm', 'model', 'profile', 'printer']);
  });

  it('times the next-visit message for the farm and each person, up to 2 hours, 0 for none', () => {
    expect(SETTINGS.visitNoticeDelayMin.scopes).toEqual(['farm', 'user']);
    expect(SETTINGS.visitNoticeDelayMin.default).toBe(15);
    expect(isValidSetting('visitNoticeDelayMin', 0)).toBe(true);
    expect(isValidSetting('visitNoticeDelayMin', 120)).toBe(true);
    expect(isValidSetting('visitNoticeDelayMin', 121)).toBe(false);
    expect(isValidSetting('visitNoticeDelayMin', -1)).toBe(false);
  });

  it('keeps the on-my-way timeout for the farm, from 5 minutes to 4 hours', () => {
    expect(SETTINGS.onMyWayTimeoutMin.scopes).toEqual(['farm']);
    expect(isValidSetting('onMyWayTimeoutMin', 4)).toBe(false);
    expect(isValidSetting('onMyWayTimeoutMin', 5)).toBe(true);
    expect(isValidSetting('onMyWayTimeoutMin', 240)).toBe(true);
    expect(isValidSetting('onMyWayTimeoutMin', 241)).toBe(false);
  });

  it('sets the health limits for the farm, a model, a profile and a printer, within sensible temperatures', () => {
    expect(SETTINGS.hostTemperatureLimitC.scopes).toEqual(['farm', 'model', 'profile', 'printer']);
    expect(SETTINGS.mcuTemperatureLimitC.scopes).toEqual(['farm', 'model', 'profile', 'printer']);

    expect(isValidSetting('hostTemperatureLimitC', 39)).toBe(false);
    expect(isValidSetting('mcuTemperatureLimitC', 150)).toBe(true);
  });

  it('homing while the bed heats is off until a model, a profile or a printer turns it on', () => {
    expect(DEFAULT_SETTINGS.homeWhileHeating).toBe('off');
    expect(SETTINGS.homeWhileHeating.scopes).toEqual(['model', 'profile', 'printer']);
    expect(isValidSetting('homeWhileHeating', 'on')).toBe(true);
    expect(isValidSetting('homeWhileHeating', 'yes')).toBe(false);
  });

  it('printing on after a runout is 0 mm until a model, a profile or a printer sets a length', () => {
    expect(DEFAULT_SETTINGS.runoutExtraMm).toBe(0);
    expect(SETTINGS.runoutExtraMm.scopes).toEqual(['model', 'profile', 'printer']);
    expect(isValidSetting('runoutExtraMm', 550)).toBe(true);
    expect(isValidSetting('runoutExtraMm', 5000)).toBe(true);
    expect(isValidSetting('runoutExtraMm', 5001)).toBe(false);
    expect(isValidSetting('runoutExtraMm', -1)).toBe(false);
  });

  it('the board fan fix is off until a model, a profile or a printer turns it on', () => {
    expect(DEFAULT_SETTINGS.quirkBoardFan).toBe('off');
    expect(SETTINGS.quirkBoardFan.scopes).toEqual(['model', 'profile', 'printer']);
    expect(isValidSetting('quirkBoardFan', 'on')).toBe(true);
    expect(isValidSetting('quirkBoardFan', 'yes')).toBe(false);
  });

  it('own Klipper config is empty text that the farm checks', () => {
    expect(DEFAULT_SETTINGS.klipperConfigText).toBe('');
    expect(SETTINGS.klipperConfigText.scopes).toEqual(['model', 'profile', 'printer']);
    expect(isValidSetting('klipperConfigText', '[fan_feedback]\nprint_delay_time: 1\n')).toBe(true);
    expect(isValidSetting('klipperConfigText', '[include laser-mouse.cfg]')).toBe(false);
    expect(isValidSetting('klipperConfigText', `[fan]\n#${'x'.repeat(19_994)}`)).toBe(false);
    expect(isValidSetting('klipperConfigText', `[fan]\n#${'x'.repeat(19_993)}`)).toBe(true);
  });

  it('archiving an empty spool and correcting its weight are farm settings, off by default', () => {
    expect(DEFAULT_SETTINGS.spoolWeightWrite).toBe('off');
    expect(SETTINGS.spoolWeightWrite.scopes).toEqual(['farm']);
    expect(DEFAULT_SETTINGS.spoolAutoArchive).toBe('off');
    expect(SETTINGS.spoolAutoArchive.scopes).toEqual(['farm']);
    expect(DEFAULT_SETTINGS.schedulerMode).toBe('off');
    expect(SETTINGS.schedulerMode.scopes).toEqual(['farm']);
  });

  it('the scheduler mode turns automatic starts on and off (rethink spec 11.6c, 16.4)', () => {
    expect(SCHEDULER_MODES).toEqual(['off', 'on']);
    expect(isValidSetting('schedulerMode', 'off')).toBe(true);
    expect(isValidSetting('schedulerMode', 'on')).toBe(true);
    expect(isValidSetting('schedulerMode', 'player')).toBe(false);
    expect(isValidSetting('schedulerMode', 'shadow')).toBe(false);
    expect(DEFAULT_SETTINGS.schedulerMode).toBe('off');
  });

  it('the M2b settings have the spec defaults and levels', () => {
    expect(DEFAULT_SETTINGS.plateAutoVersion).toBe('off');
    expect(DEFAULT_SETTINGS.printerPathTemplate).toBe('{customer}/{plate} v{version}');
    expect(DEFAULT_SETTINGS.printerPathPrefix).toBe('');
    expect(DEFAULT_SETTINGS.printerFileNamesUtf8).toBe('on');
    expect(DEFAULT_SETTINGS.sharedFolderName).toBe('Shared');
    expect(DEFAULT_SETTINGS.oneOffKeepDays).toBe(0);
    expect(DEFAULT_SETTINGS.oneOffFolderName).toBe('One-off');
    expect(DEFAULT_SETTINGS.printerUploadConcurrency).toBe(2);
    expect(DEFAULT_SETTINGS.gcodeMaxMiB).toBe(512);
    expect(DEFAULT_SETTINGS.fileBackendGcode).toBe('disk');
    expect(SETTINGS.printerFileNamesUtf8.scopes).toEqual(['model', 'profile', 'printer']);
    expect(SETTINGS.printerPathPrefix.scopes).toEqual(['farm', 'model', 'profile', 'printer']);
    for (const key of [
      'plateAutoVersion',
      'fillComputeAt',
      'plateNameModel',
      'plateNameProfile',
      'plateNameNozzle',
      'plateNameNozzleType',
      'plateNameFilament',
      'filesAutoDistribute',
      'printerPathTemplate',
      'sharedFolderName',
      'oneOffKeepDays',
      'oneOffFolderName',
      'printerUploadConcurrency',
      'gcodeMaxMiB',
      'projectMaxMiB',
      'fileBackendGcode',
    ] as const) {
      expect(SETTINGS[key].scopes, key).toEqual(['farm']);
    }
  });

  it('keeping space free on printers is off by default, on every level of what a printer is', () => {
    expect(DEFAULT_SETTINGS.printerKeepFreeMiB).toBe(0);
    expect(DEFAULT_SETTINGS.printerKeepFreePct).toBe(0);
    expect(DEFAULT_SETTINGS.printerDeleteOthersFiles).toBe('off');
    for (const key of [
      'printerKeepFreeMiB',
      'printerKeepFreePct',
      'printerDeleteOthersFiles',
    ] as const) {
      expect(SETTINGS[key].scopes, key).toEqual(['farm', 'model', 'profile', 'printer']);
    }
    expect(isValidSetting('printerKeepFreeMiB', 1_048_576)).toBe(true);
    expect(isValidSetting('printerKeepFreeMiB', 1_048_577)).toBe(false);
    expect(isValidSetting('printerKeepFreeMiB', -1)).toBe(false);
    expect(isValidSetting('printerKeepFreePct', 90)).toBe(true);
    expect(isValidSetting('printerKeepFreePct', 91)).toBe(false);
    expect(isValidSetting('printerDeleteOthersFiles', 'on')).toBe(true);
  });

  it('gcode compression is on at level 3 by default, for the farm only', () => {
    expect(DEFAULT_SETTINGS.gcodeCompress).toBe('on');
    expect(DEFAULT_SETTINGS.gcodeCompressLevel).toBe(3);
    expect(SETTINGS.gcodeCompress.scopes).toEqual(['farm']);
    expect(SETTINGS.gcodeCompressLevel.scopes).toEqual(['farm']);
  });

  it('the compression level stays between 1 and 19', () => {
    expect(isValidSetting('gcodeCompressLevel', 0)).toBe(false);
    expect(isValidSetting('gcodeCompressLevel', 1)).toBe(true);
    expect(isValidSetting('gcodeCompressLevel', 19)).toBe(true);
    expect(isValidSetting('gcodeCompressLevel', 20)).toBe(false);
  });

  it('a template that gives an empty path is refused', () => {
    expect(isValidSetting('printerPathTemplate', '/')).toBe(false);
    expect(isValidSetting('printerPathTemplate', '')).toBe(false);
    expect(isValidSetting('printerPathTemplate', '{plate}')).toBe(true);
  });

  it('a prefix with a leading slash, .., an empty folder or a backslash is refused', () => {
    for (const bad of ['/farm', 'farm/../x', 'farm//shelf', 'farm\\shelf', 'farm\u0007']) {
      expect(isValidSetting('printerPathPrefix', bad), bad).toBe(false);
    }
    for (const good of ['', 'farm', 'farm/', 'cat-tower/shelf-2']) {
      expect(isValidSetting('printerPathPrefix', good), good).toBe(true);
    }
  });

  it('upload concurrency, the gcode size and the shared folder have their bounds', () => {
    expect(isValidSetting('printerUploadConcurrency', 0)).toBe(false);
    expect(isValidSetting('printerUploadConcurrency', 8)).toBe(true);
    expect(isValidSetting('printerUploadConcurrency', 9)).toBe(false);
    expect(isValidSetting('gcodeMaxMiB', 0)).toBe(false);
    expect(isValidSetting('gcodeMaxMiB', 4096)).toBe(true);
    expect(isValidSetting('gcodeMaxMiB', 4097)).toBe(false);
    expect(isValidSetting('sharedFolderName', 'Cat things')).toBe(true);
    expect(isValidSetting('sharedFolderName', '')).toBe(false);
    expect(isValidSetting('sharedFolderName', '..')).toBe(false);
    expect(isValidSetting('sharedFolderName', 'x'.repeat(61))).toBe(false);
    expect(isValidSetting('oneOffKeepDays', 0)).toBe(true);
    expect(isValidSetting('oneOffKeepDays', 3650)).toBe(true);
    expect(isValidSetting('oneOffKeepDays', -1)).toBe(false);
    expect(isValidSetting('oneOffKeepDays', 3651)).toBe(false);
    expect(isValidSetting('oneOffFolderName', 'Cat one-offs')).toBe(true);
    expect(isValidSetting('oneOffFolderName', '')).toBe(false);
    expect(isValidSetting('oneOffFolderName', '..')).toBe(false);
    expect(isValidSetting('fileBackendGcode', 'database')).toBe(true);
    expect(isValidSetting('fileBackendGcode', 's3')).toBe(false);
  });

  it('lets a person override everything but the settings only the farm holds', () => {
    expect(USER_SETTING_KEYS).toEqual([
      'language',
      'timeZone',
      'visitToleranceMin',
      'visitIntervalMin',
      'visitIdleAllowance',
      'clearMinS',
      'clearMaxS',
      'notificationGroupS',
      'closedMessages',
      'visitNoticeDelayMin',
      'spoolRunoutNotice',
      'spoolRunoutAway',
      'visitCallGatherMin',
      'visitNextNearMin',
      'notifyNowTelegram',
      'notifyVisitTelegram',
      'notifyDispatcherTelegram',
      'notifyNowGoogleChat',
      'notifyVisitGoogleChat',
      'notifyDispatcherGoogleChat',
      'notifyNowPush',
      'notifyVisitPush',
      'notifyDispatcherPush',
      'notifyKinds',
      'visitLights',
      'displayStyleComputer',
      'displayPlacesComputer',
      'displaySortComputer',
      'displayStylePhone',
      'displayPlacesPhone',
      'displaySortPhone',
      'attentionGroupOrder',
      'animations',
      'tabBadge',
      'searchResults',
      'bedMeshView',
      'wakeOnFailure',
      'conditionColumns',
      'conditionSort',
      'walkButtonsComputer',
      'walkButtonsPhone',
      'walkIntervalS',
      'walkLightAhead',
      'shiftEndAskLeadMin',
      'spoolChangeMaxS',
      'lightAuto',
      'lightIdleMin',
    ]);
    expect(SETTINGS.notificationGroupS.scopes).toEqual(['farm', 'user']);
    expect(SETTINGS.closedMessages.scopes).toEqual(['farm', 'user']);
  });

  it('turns the logo animation on or off for the farm, each person and each kiosk, on by default (spec 11)', () => {
    expect(SETTINGS.animations.scopes).toEqual(['farm', 'user', 'kiosk']);
    expect(SETTINGS.animations.type).toEqual({ kind: 'choice', values: ['on', 'off'] });
    expect(DEFAULT_SETTINGS.animations).toBe('on');
    expect(isValidSetting('animations', 'on')).toBe(true);
    expect(isValidSetting('animations', 'off')).toBe(true);
    expect(isValidSetting('animations', 'auto')).toBe(false);
    expect(isValidSetting('animations', true)).toBe(false);
    expect(isValidSetting('animations', null)).toBe(false);
  });

  it('keeps a person’s columns and sort of the printer condition table, with no farm value', () => {
    expect(SETTINGS.conditionColumns.scopes).toEqual(['user']);
    expect(SETTINGS.conditionSort.scopes).toEqual(['user']);
    expect(DEFAULT_SETTINGS.conditionColumns).toBe('state,warnings,bed,spool,rejects,failed,time');
    expect(DEFAULT_SETTINGS.conditionSort).toBe('state:asc');
    expect(isValidSetting('conditionColumns', 'state,cpu,uptime')).toBe(true);
    expect(isValidSetting('conditionColumns', 'state,bedTime,bedDrift')).toBe(true);
    expect(isValidSetting('conditionSort', 'bedDrift:desc')).toBe(true);
    expect(isValidSetting('conditionSort', 'time:asc')).toBe(true);
    // State always shows; a column twice or one the table lacks is refused.
    expect(isValidSetting('conditionColumns', 'cpu,uptime')).toBe(false);
    expect(isValidSetting('conditionColumns', 'state,cpu,cpu')).toBe(false);
    expect(isValidSetting('conditionColumns', 'state,whiskers')).toBe(false);
    expect(isValidSetting('conditionSort', 'rejects:desc')).toBe(true);
    expect(isValidSetting('conditionSort', 'whiskers:asc')).toBe(false);
  });

  it('keeps how a person views a bed mesh, 2D by default, with no farm value', () => {
    expect(SETTINGS.bedMeshView.scopes).toEqual(['user']);
    expect(SETTINGS.bedMeshView.type).toEqual({ kind: 'choice', values: ['2d', '3d'] });
    expect(DEFAULT_SETTINGS.bedMeshView).toBe('2d');
    expect(isValidSetting('bedMeshView', '3d')).toBe(true);
    expect(isValidSetting('bedMeshView', '4d')).toBe(false);
  });

  it('the walk-through settings have a farm value and a personal one', () => {
    for (const key of [
      'walkButtonsComputer',
      'walkButtonsPhone',
      'walkIntervalS',
      'walkLightAhead',
    ] as const) {
      expect(SETTINGS[key].scopes).toEqual(['farm', 'user']);
    }
    const positions = { kind: 'choice', values: ['beside', 'above', 'below'] };
    expect(SETTINGS.walkButtonsComputer.type).toEqual(positions);
    expect(SETTINGS.walkButtonsPhone.type).toEqual(positions);
    expect(SETTINGS.walkIntervalS.type).toEqual({ kind: 'integer', minimum: 3, maximum: 120 });
    expect(SETTINGS.walkLightAhead.type).toEqual({ kind: 'integer', minimum: 0, maximum: 2 });
    expect(isValidSetting('walkButtonsPhone', 'above')).toBe(true);
    expect(isValidSetting('walkButtonsPhone', 'around')).toBe(false);
    expect(isValidSetting('walkIntervalS', 3)).toBe(true);
    expect(isValidSetting('walkIntervalS', 120)).toBe(true);
    expect(isValidSetting('walkIntervalS', 2)).toBe(false);
    expect(isValidSetting('walkIntervalS', 121)).toBe(false);
    expect(isValidSetting('walkIntervalS', 7.5)).toBe(false);
    expect(isValidSetting('walkLightAhead', 0)).toBe(true);
    expect(isValidSetting('walkLightAhead', 2)).toBe(true);
    expect(isValidSetting('walkLightAhead', 3)).toBe(false);
  });

  it('shows a badge on the tab icon, for the farm and for each person, on by default', () => {
    expect(SETTINGS.tabBadge.scopes).toEqual(['farm', 'user']);
    expect(SETTINGS.tabBadge.type).toEqual({ kind: 'choice', values: ['on', 'off'] });
    expect(DEFAULT_SETTINGS.tabBadge).toBe('on');
    expect(isValidSetting('tabBadge', 'on')).toBe(true);
    expect(isValidSetting('tabBadge', 'off')).toBe(true);
    expect(isValidSetting('tabBadge', 'auto')).toBe(false);
    expect(isValidSetting('tabBadge', true)).toBe(false);
    expect(isValidSetting('tabBadge', null)).toBe(false);
  });

  it('says of a spool that will run out as the farm, a location or a person chose', () => {
    for (const [key, other] of [
      ['spoolRunoutNotice', 'line'],
      ['spoolRunoutAway', 'at_once'],
    ] as const) {
      expect(SETTINGS[key].scopes).toEqual(['farm', 'location', 'user']);
      expect(isValidSetting(key, other)).toBe(true);
      expect(isValidSetting(key, 'meow')).toBe(false);
    }
    const values: SettingValues = {
      farm: { [FARM_TARGET]: { spoolRunoutNotice: 'line' } },
      location: { cattery: { spoolRunoutNotice: 'visit' } },
      user: { ann: { spoolRunoutNotice: 'line' } },
    };
    const at = (context: SettingContext) =>
      resolveSetting(settingDefinition('spoolRunoutNotice'), values, context);
    expect(at({ location: 'attic' })).toEqual({ value: 'line', from: 'farm' });
    expect(at({ location: 'cattery', user: 'bob' })).toEqual({ value: 'visit', from: 'location' });
    expect(at({ location: 'cattery', user: 'ann' })).toEqual({ value: 'line', from: 'user' });
  });

  it('shows search results by section or in one list, for the farm and for each person', () => {
    expect(SETTINGS.searchResults.scopes).toEqual(['farm', 'user']);
    expect(DEFAULT_SETTINGS.searchResults).toBe('sections');
    expect(isValidSetting('searchResults', 'list')).toBe(true);
    expect(isValidSetting('searchResults', 'grid')).toBe(false);
  });

  it('lets a printer model, a profile and a printer override the temperature limits, cooling, offline and bed level settings', () => {
    expect(PRINTER_SETTING_KEYS).toEqual([
      'chooseTogetherMin',
      'groupPick',
      'spoolRunoutNotice',
      'spoolRunoutAway',
      'hostTemperatureLimitC',
      'mcuTemperatureLimitC',
      'coolingMin',
      'offlineNotifyMin',
      'linkLossIdleS',
      'linkLossPrintingMin',
      'leftOnWarnMin',
      'pausedHotNozzle',
      'visitNozzleHeat',
      ...BED_SETTING_KEYS,
      'preheatMin',
      'startMeshMin',
      'homeWhileHeating',
      'runoutExtraMm',
      'quirkBoardFan',
      'quirkScreenPrepares',
      'klipperConfigText',
      'startCost',
      'lightAuto',
      'lightIdleMin',
      'lightOnDelayS',
      'lightOffGraceS',
      'lightControl',
      'lightBrightnessPct',
      'lightColour',
      'cameraAccess',
      'printerFileNamesUtf8',
      'printerPathPrefix',
      'printerKeepFreeMiB',
      'printerKeepFreePct',
      'printerDeleteOthersFiles',
      'serviceFileCleared',
      'serviceFileAllRejected',
      'serviceFileSomeRejected',
      'serviceFileRepeat',
      'repeatStopsOnShortSpool',
      'serviceFileSpoolReplaced',
      'serviceFileRepair',
      'serviceFileRepairAllRejected',
      'serviceThumbnails',
      'serviceThumbnailStyle',
      'loadFilamentMacro',
      'unloadFilamentMacro',
      'levelMacro',
      'bedMeshMacro',
      'screwsTiltMacro',
      'screwsToleranceMm',
      'coldPullMacro',
      'allowedMacros',
      'coldPullHotC',
      'coldPullColdC',
      'manualReminderMin',
    ]);
    expect(SETTINGS.coolingMin.scopes).toEqual(['farm', 'model', 'profile', 'printer']);
    expect(SETTINGS.offlineNotifyMin.scopes).toEqual(['farm', 'model', 'profile', 'printer']);
    expect(SETTINGS.leftOnWarnMin.scopes).toEqual(['farm', 'model', 'profile', 'printer']);
    for (const key of SETTING_KEYS) {
      if (PRINTER_SETTING_KEYS.includes(key as never)) continue;
      expect(SETTINGS[key].scopes, key).not.toContain('model');
      expect(SETTINGS[key].scopes, key).not.toContain('profile');
      expect(SETTINGS[key].scopes, key).not.toContain('printer');
    }
  });

  it('keeps the person and the printer apart, except on the light scale', () => {
    const both = SETTING_KEYS.filter((key) => {
      const scopes = SETTINGS[key].scopes;
      return scopes.includes('user') && scopes.includes('printer');
    });
    expect(both).toEqual(['lightAuto', 'lightIdleMin']);
  });

  it('sets how the farm page shows printers for a computer and a phone, farm and person', () => {
    for (const key of [
      'displayStyleComputer',
      'displayStylePhone',
      'displayPlacesComputer',
      'displayPlacesPhone',
    ] as const) {
      expect(SETTINGS[key].scopes, key).toEqual(['farm', 'user']);
    }
    for (const style of DISPLAY_STYLES) {
      expect(isValidSetting('displayStyleComputer', style)).toBe(true);
    }
    expect(DISPLAY_STYLES).toEqual([
      'cards',
      'large',
      'small',
      'tablePlaces',
      'table',
      'tallTable',
      'cameras',
    ]);
    expect(isValidSetting('displayStylePhone', 'tiles')).toBe(false);
    expect(isValidSetting('displayPlacesPhone', 'first')).toBe(true);
    expect(isValidSetting('displayPlacesPhone', 'some')).toBe(false);
  });

  it('keeps the sort of the one table for each person only, column and direction', () => {
    expect(SETTINGS.displaySortComputer.scopes).toEqual(['user']);
    expect(SETTINGS.displaySortPhone.scopes).toEqual(['user']);
    expect(isValidSetting('displaySortComputer', 'state:desc')).toBe(true);
    expect(isValidSetting('displaySortComputer', 'file:asc')).toBe(true);
    expect(isValidSetting('displaySortComputer', 'cell:asc')).toBe(false);
    expect(isValidSetting('displaySortComputer', 'name')).toBe(false);
  });

  it('takes the order of the Needs you groups as every group exactly once', () => {
    expect(SETTINGS.attentionGroupOrder.scopes).toEqual(['farm', 'user']);
    expect(
      isValidSetting('attentionGroupOrder', [
        'overrun',
        'paused',
        'load_filament',
        'clear',
        'check',
      ]),
    ).toBe(true);
    expect(
      isValidSetting('attentionGroupOrder', ['check', 'clear', 'load_filament', 'paused']),
    ).toBe(false);
    expect(
      isValidSetting('attentionGroupOrder', [
        'check',
        'check',
        'load_filament',
        'paused',
        'overrun',
      ]),
    ).toBe(false);
    expect(
      isValidSetting('attentionGroupOrder', ['check', 'clear', 'load_filament', 'paused', 'naps']),
    ).toBe(false);
    expect(isValidSetting('attentionGroupOrder', 'check')).toBe(false);
  });

  it('accepts every time zone the runtime knows, aliases included', () => {
    for (const zone of ['Asia/Kolkata', 'Asia/Calcutta', 'UTC', 'America/New_York']) {
      expect(isValidSetting('timeZone', zone)).toBe(true);
    }
    expect(isValidSetting('timeZone', 'Mars/Olympus')).toBe(false);
    expect(isValidSetting('timeZone', '')).toBe(false);
  });

  it('refuses names that are not an IANA area and place, except UTC', () => {
    // Runtimes accept offsets and a few legacy names, but none of them follows daylight saving the
    // way a place does, and some browsers do not know offsets at all.
    for (const zone of ['+05:30', '-08:00', '+0530', 'EST5EDT', 'Zulu', 'GMT']) {
      expect(isValidSetting('timeZone', zone)).toBe(false);
    }
    expect(isValidSetting('timeZone', 'Etc/GMT-14')).toBe(true);
    expect(isValidSetting('timeZone', 'America/Argentina/Cordoba')).toBe(true);
  });

  it('checks values against their type and bounds', () => {
    expect(isValidSetting('language', 'uk')).toBe(true);
    expect(isValidSetting('language', 'de')).toBe(false);
    expect(isValidSetting('timeZone', 'Europe/Paris')).toBe(true);
    expect(isValidSetting('timeZone', 'Catland/Purrville')).toBe(false);
    expect(isValidSetting('timeZone', 42)).toBe(false);
    expect(isValidSetting('visitToleranceMin', 240)).toBe(true);
    expect(isValidSetting('visitToleranceMin', 241)).toBe(false);
    expect(isValidSetting('visitToleranceMin', -1)).toBe(false);
    expect(isValidSetting('visitToleranceMin', 7.5)).toBe(false);
    expect(isValidSetting('visitToleranceMin', '20')).toBe(false);
    expect(isValidSetting('visitIntervalMin', 720)).toBe(true);
    expect(isValidSetting('visitIntervalMin', 721)).toBe(false);
    expect(isValidSetting('visitIdleAllowance', 100)).toBe(true);
    expect(isValidSetting('visitIdleAllowance', 101)).toBe(false);
    expect(isValidSetting('visitIdleAllowance', -1)).toBe(false);
    expect(isValidSetting('clearMinS', 0)).toBe(true);
    expect(isValidSetting('clearMinS', 600)).toBe(true);
    expect(isValidSetting('clearMinS', 601)).toBe(false);
    expect(isValidSetting('clearMaxS', 1800)).toBe(true);
    expect(isValidSetting('clearMaxS', 1801)).toBe(false);
    expect(isValidSetting('notificationGroupS', 600)).toBe(true);
    expect(isValidSetting('notificationGroupS', 601)).toBe(false);
    expect(SETTINGS.closedMessages.default).toBe('leave');
    expect(isValidSetting('closedMessages', 'mark')).toBe(true);
    expect(isValidSetting('closedMessages', 'remove')).toBe(true);
    expect(isValidSetting('closedMessages', 'edit')).toBe(false);
  });
});

describe('decimal settings', () => {
  it('accepts a finite number in range that is a whole multiple of the step', () => {
    expect(SETTINGS.bedLimitMm.type).toEqual({
      kind: 'decimal',
      minimum: 0.05,
      maximum: 5,
      step: 0.01,
    });
    expect(isValidSetting('bedLimitMm', 0.5)).toBe(true);
    expect(isValidSetting('bedLimitMm', 0.52)).toBe(true);
    expect(isValidSetting('bedLimitMm', 0.05)).toBe(true);
    expect(isValidSetting('bedLimitMm', 5)).toBe(true);
    expect(isValidSetting('bedLimitMm', 0.001)).toBe(false);
    expect(isValidSetting('bedLimitMm', 0.504)).toBe(false);
    expect(isValidSetting('bedLimitMm', 5.01)).toBe(false);
    expect(isValidSetting('bedLimitMm', Number.NaN)).toBe(false);
    expect(isValidSetting('bedLimitMm', Number.POSITIVE_INFINITY)).toBe(false);
    expect(isValidSetting('bedLimitMm', '0.5')).toBe(false);
    expect(isValidSetting('bedLimitMm', null)).toBe(false);
  });

  it('lets the quick limit be 0 for unset, up to 10 mm', () => {
    expect(isValidSetting('bedQuickLimitMm', 0)).toBe(true);
    expect(isValidSetting('bedQuickLimitMm', 1.37)).toBe(true);
    expect(isValidSetting('bedQuickLimitMm', 10)).toBe(true);
    expect(isValidSetting('bedQuickLimitMm', 10.01)).toBe(false);
    expect(isValidSetting('bedQuickLimitMm', -0.01)).toBe(false);
  });
});

describe('text settings', () => {
  it('accepts the measurement command only when it parses, within 1000 characters', () => {
    expect(SETTINGS.bedCommand.type).toMatchObject({ kind: 'text', maxLength: 1000 });
    expect(isValidSetting('bedCommand', DEFAULT_SETTINGS.bedCommand)).toBe(true);
    expect(isValidSetting('bedCommand', 'SAVE_CONFIG')).toBe(false);
    expect(isValidSetting('bedCommand', 42)).toBe(false);
    // Blank lines parse, so only the length refuses this one.
    expect(parseMeasurementCommand(`${'\n'.repeat(1000)}${DEFAULT_MEASUREMENT_COMMAND}`).ok).toBe(
      true,
    );
    expect(isValidSetting('bedCommand', `${'\n'.repeat(1000)}${DEFAULT_MEASUREMENT_COMMAND}`)).toBe(
      false,
    );
  });
});

describe('the bed level check settings', () => {
  it('has the bounds of the spec', () => {
    expect(isValidSetting('bedCheck', 'on')).toBe(true);
    expect(isValidSetting('bedCheck', 'yes')).toBe(false);
    expect(isValidSetting('bedAutoMeasure', 'off')).toBe(true);
    expect(isValidSetting('bedIntervalDays', 0)).toBe(false);
    expect(isValidSetting('bedIntervalDays', 90)).toBe(true);
    expect(isValidSetting('bedIntervalDays', 91)).toBe(false);
    expect(isValidSetting('bedForceDays', 0)).toBe(true);
    expect(isValidSetting('bedForceDays', 365)).toBe(true);
    expect(isValidSetting('bedForceDays', 366)).toBe(false);
    expect(isValidSetting('bedTempC', 120)).toBe(true);
    expect(isValidSetting('bedTempC', 121)).toBe(false);
    expect(isValidSetting('bedNoPlateTempC', 29)).toBe(false);
    expect(isValidSetting('bedNoPlateTempC', 30)).toBe(true);
    expect(isValidSetting('bedSoakHeightMm', 0)).toBe(false);
    expect(isValidSetting('bedSoakHeightMm', 100)).toBe(true);
    expect(isValidSetting('bedSoakMin', 0)).toBe(true);
    expect(isValidSetting('bedSoakMin', 121)).toBe(false);
    expect(isValidSetting('bedNozzleTempC', 300)).toBe(true);
    expect(isValidSetting('bedNozzleTempC', 301)).toBe(false);
  });

  it('can be set for the farm, a model, a profile and a printer, not for a person', () => {
    for (const key of BED_SETTING_KEYS) {
      expect(SETTINGS[key].scopes, key).toEqual(['farm', 'model', 'profile', 'printer']);
    }
  });

  it('is read at the model and printer level, and an invalid stored value is dropped', () => {
    const stored = { bedLimitMm: 0.3, bedCommand: 'SAVE_CONFIG', bedCheck: 'on' };
    expect(readSettings(stored, 'model')).toEqual({ bedLimitMm: 0.3, bedCheck: 'on' });
    expect(readSettings(stored, 'profile')).toEqual({ bedLimitMm: 0.3, bedCheck: 'on' });
    expect(readSettings(stored, 'printer')).toEqual({ bedLimitMm: 0.3, bedCheck: 'on' });
    expect(readSettings({ bedLimitMm: 0.001 }, 'farm')).toEqual({});
    expect(readSettings(stored, 'user')).toEqual({});
  });

  it('resolves a printer value from the printer, its model or the farm', () => {
    expect(
      resolvePrinterSettings(
        { bedLimitMm: 0.4 },
        { model: { bedLimitMm: 0.3 }, profile: {}, printer: { bedIntervalDays: 3 } },
      ),
    ).toMatchObject({
      bedLimitMm: { value: 0.3, from: 'model' },
      bedIntervalDays: { value: 3, from: 'printer' },
      bedSoakMin: { value: 20, from: 'farm' },
    });
  });
});

describe('readSettings', () => {
  it('readSettings drops a key that may not be stored at the level', () => {
    expect(readSettings({ coolingMin: 20, language: 'uk' }, 'place')).toEqual({});
    expect(readSettings({ coolingMin: 20 }, 'location')).toEqual({});
    expect(readSettings({ coolingMin: 20 }, 'order')).toEqual({});
  });

  it('drops unknown keys, invalid values and keys outside the scope', () => {
    const stored = {
      language: 'uk',
      visitToleranceMin: 999,
      catnipLevel: 11,
      onMyWayTimeoutMin: 45,
    };
    expect(readSettings(stored, 'farm')).toEqual({ language: 'uk', onMyWayTimeoutMin: 45 });
    expect(readSettings(stored, 'user')).toEqual({ language: 'uk' });
  });

  it('keeps a setting a person alone may hold out of the farm layer', () => {
    const stored = { displaySortPhone: 'state:asc', displayStylePhone: 'small' };
    expect(readSettings(stored, 'farm')).toEqual({ displayStylePhone: 'small' });
    expect(readSettings(stored, 'user')).toEqual(stored);
  });

  it('reads a printer model’s or a printer’s layer with only the settings they may override', () => {
    const stored = { coolingMin: 10, offlineNotifyMin: 999, language: 'uk' };
    expect(readSettings(stored, 'model')).toEqual({ coolingMin: 10 });
    expect(readSettings(stored, 'profile')).toEqual({ coolingMin: 10 });
    expect(readSettings(stored, 'printer')).toEqual({ coolingMin: 10 });
  });
});

describe('resolveSetting', () => {
  const equipment = {
    key: 'coolingMin',
    scopes: ['farm', 'location', 'place', 'printer'],
    default: 0,
  } as const;
  const catalog = {
    key: 'coolingMin',
    scopes: ['farm', 'model', 'profile', 'printer'],
    default: 0,
  } as const;
  const values = {
    farm: { farm: { coolingMin: 10 } },
    location: { cattery: { coolingMin: 30 } },
    place: { 'cat-tree': { coolingMin: 60 } },
    model: { kitten: { coolingMin: 45 } },
  };

  it('the equipment chain walks printer, place, location, farm', () => {
    const context = { printer: 'luna', place: 'cat-tree', location: 'cattery' };
    expect(resolveSetting(equipment, values, context)).toEqual({ value: 60, from: 'place' });
    expect(
      resolveSetting(equipment, { ...values, printer: { luna: { coolingMin: 5 } } }, context),
    ).toEqual({ value: 5, from: 'printer' });
  });

  it('a scope the context cannot reach is skipped', () => {
    expect(resolveSetting(equipment, values, { printer: 'luna', location: 'cattery' })).toEqual({
      value: 30,
      from: 'location',
    });
    expect(resolveSetting(equipment, values, {})).toEqual({ value: 10, from: 'farm' });
  });

  it('the catalog chain ignores place and location', () => {
    const context = { printer: 'luna', place: 'cat-tree', location: 'cattery', model: 'kitten' };
    expect(resolveSetting(catalog, values, context)).toEqual({ value: 45, from: 'model' });
    expect(resolveSetting(catalog, values, { place: 'cat-tree' })).toEqual({
      value: 10,
      from: 'farm',
    });
  });

  it('takes the default, from the farm, when no level has a value', () => {
    expect(resolveSetting(equipment, {}, { printer: 'luna' })).toEqual({ value: 0, from: 'farm' });
  });
});

describe('resolveSettings', () => {
  const TARGETS = {
    location: 'cattery',
    place: 'cat-tree',
    printer: 'luna',
    model: 'kitten',
    profile: 'kitten-fine',
    order: 'laser-mouse',
    queue: 'night-shift',
    user: 'whiskers',
    kiosk: 'farm-screen',
  } as const satisfies Record<Exclude<SettingScope, 'farm'>, string>;
  /** The levels in the order of `SPECIFICITY`, which `settings.ts` does not export. */
  const LEVELS: readonly SettingScope[] = [
    'kiosk',
    'user',
    'order',
    'printer',
    'profile',
    'model',
    'place',
    'queue',
    'location',
    'farm',
  ];
  const BELOW_FARM = LEVELS.filter((level) => level !== 'farm') as Exclude<SettingScope, 'farm'>[];

  /** A stored value per level: each level holds every key its scopes allow, marked by level. */
  function storedAt(level: SettingScope, keep: (key: SettingKey) => boolean): SettingValues {
    const stored = Object.fromEntries(
      SETTING_KEYS.filter((key) => SETTINGS[key].scopes.includes(level) && keep(key)).map((key) => [
        key,
        `${level}:${key}`,
      ]),
    ) as Partial<Settings>;
    const target = level === 'farm' ? FARM_TARGET : TARGETS[level];
    return { [level]: { [target]: stored } };
  }

  const full: SettingValues = Object.assign(
    {},
    ...LEVELS.map((level) => storedAt(level, () => true)),
  );
  const sparse: SettingValues = Object.assign(
    {},
    ...LEVELS.map((level, i) =>
      storedAt(level, (key) => (SETTING_KEYS.indexOf(key) + i) % 2 === 0),
    ),
  );

  /** Every context the nine levels below the farm make, one per subset of them: 512. */
  const contexts: SettingContext[] = Array.from({ length: 2 ** BELOW_FARM.length }, (_, mask) =>
    Object.fromEntries(
      BELOW_FARM.filter((_, bit) => mask & (1 << bit)).map((level) => [level, TARGETS[level]]),
    ),
  );

  /** `resolveSetting` key by key: the reference the batch form must match. */
  function oneByOne(keys: readonly SettingKey[], values: SettingValues, context: SettingContext) {
    return Object.fromEntries(
      keys.map((key) => [key, resolveSetting(settingDefinition(key), values, context)]),
    );
  }

  it('gives what resolveSetting gives, for every key and every set of levels the context reaches', () => {
    expect(contexts).toHaveLength(512);
    for (const context of contexts) {
      expect(resolveSettings(SETTING_KEYS, full, context), JSON.stringify(context)).toEqual(
        oneByOne(SETTING_KEYS, full, context),
      );
    }
  });

  it('falls through a level that holds nothing for a key, as resolveSetting does', () => {
    for (const context of contexts) {
      expect(resolveSettings(SETTING_KEYS, sparse, context), JSON.stringify(context)).toEqual(
        oneByOne(SETTING_KEYS, sparse, context),
      );
    }
  });

  it('keeps a stored 0 or empty text instead of falling through', () => {
    const values: SettingValues = {
      farm: { [FARM_TARGET]: { coolingMin: 30, bedCommand: 'BED_MESH_CALIBRATE' } },
      printer: { luna: { coolingMin: 0, bedCommand: '' } },
    };
    const context = { printer: 'luna' };
    const resolved = resolveSettings(['coolingMin', 'bedCommand'], values, context);
    expect(resolved).toEqual({
      coolingMin: { value: 0, from: 'printer' },
      bedCommand: { value: '', from: 'printer' },
    });
    expect(resolved).toEqual(oneByOne(['coolingMin', 'bedCommand'], values, context));
  });

  it('skips a level whose target holds no values', () => {
    const context = { printer: 'tom', user: 'felix', profile: TARGETS.profile };
    expect(resolveSettings(SETTING_KEYS, full, context)).toEqual(
      oneByOne(SETTING_KEYS, full, context),
    );
    expect(resolveSettings(['coolingMin'], full, context).coolingMin).toEqual({
      value: 'profile:coolingMin',
      from: 'profile',
    });
  });

  it('takes the defaults, from the farm, when nothing is stored', () => {
    expect(resolveSettings(SETTING_KEYS, {}, {})).toEqual(
      Object.fromEntries(
        SETTING_KEYS.map((key) => [key, { value: SETTINGS[key].default, from: 'farm' }]),
      ),
    );
    expect(resolveSettings(['displaySortComputer'], {}, { user: 'whiskers' })).toEqual({
      displaySortComputer: { value: 'name:asc', from: 'farm' },
    });
  });

  it('resolves only the keys it is given', () => {
    expect(resolveSettings([], full, {})).toEqual({});
    expect(Object.keys(resolveSettings(['coolingMin', 'lightColour'], full, {}))).toEqual([
      'coolingMin',
      'lightColour',
    ]);
    expect(Object.keys(resolveSettings(['coolingMin', 'coolingMin'], full, {}))).toEqual([
      'coolingMin',
    ]);
  });

  it('types each value by its key', () => {
    expectTypeOf(resolveSettings(['coolingMin', 'lightControl'], {}, {})).toEqualTypeOf<{
      coolingMin: { value: number; from: SettingScope };
      lightControl: { value: 'together' | 'manager' | 'enforced'; from: SettingScope };
    }>();
  });
});

describe('resolvePrinterSettings', () => {
  it('takes how long a cleared printer waits for its visit from its location (rethink spec 7.3a)', () => {
    expect(SETTINGS.chooseTogetherMin.scopes).toEqual(['farm', 'location']);
    expect(SETTINGS.chooseTogetherMin.default).toBe(10);
    expect(isValidSetting('chooseTogetherMin', 0)).toBe(true);
    expect(isValidSetting('chooseTogetherMin', 60)).toBe(true);
    expect(isValidSetting('chooseTogetherMin', 61)).toBe(false);
    expect(resolvePrinterSettings({}, NO_OVERRIDES)).toMatchObject({
      chooseTogetherMin: { value: 10, from: 'farm' },
    });
    expect(
      resolvePrinterSettings(
        { chooseTogetherMin: 5 },
        { ...NO_OVERRIDES, location: { chooseTogetherMin: 2 } },
      ),
    ).toMatchObject({ chooseTogetherMin: { value: 2, from: 'location' } });
  });

  it('takes the camera access of the printer’s location, under the model, profile and printer', () => {
    const location = { cameraAccess: 'direct' as const };
    expect(resolvePrinterSettings({}, { ...NO_OVERRIDES, location })).toMatchObject({
      cameraAccess: { value: 'direct', from: 'location' },
    });
    expect(
      resolvePrinterSettings({}, { ...NO_OVERRIDES, location, model: { cameraAccess: 'server' } }),
    ).toMatchObject({ cameraAccess: { value: 'server', from: 'model' } });
    expect(resolvePrinterSettings({}, NO_OVERRIDES)).toMatchObject({
      cameraAccess: { value: 'server', from: 'farm' },
    });
  });

  it('takes the farm value, or the default, when nothing overrides it', () => {
    expect(resolvePrinterSettings({ coolingMin: 15 }, NO_OVERRIDES)).toMatchObject({
      coolingMin: { value: 15, from: 'farm' },
      offlineNotifyMin: { value: 5, from: 'farm' },
    });
  });

  it('takes the model’s value over the farm’s, and the printer’s over both', () => {
    const farm = { coolingMin: 15, offlineNotifyMin: 10 };
    expect(
      resolvePrinterSettings(farm, {
        ...NO_OVERRIDES,
        model: { coolingMin: 30, offlineNotifyMin: 2 },
      }),
    ).toMatchObject({
      coolingMin: { value: 30, from: 'model' },
      offlineNotifyMin: { value: 2, from: 'model' },
    });
    expect(
      resolvePrinterSettings(farm, {
        ...NO_OVERRIDES,
        model: { coolingMin: 30 },
        printer: { coolingMin: 0 },
      }),
    ).toMatchObject({
      coolingMin: { value: 0, from: 'printer' },
      offlineNotifyMin: { value: 10, from: 'farm' },
    });
  });

  it('takes the profile’s value over the model’s, and the printer’s over both', () => {
    const farm = { coolingMin: 15 };
    const model = { coolingMin: 30, offlineNotifyMin: 2 };
    expect(
      resolvePrinterSettings(farm, { model, profile: { coolingMin: 45 }, printer: {} }),
    ).toMatchObject({
      coolingMin: { value: 45, from: 'profile' },
      offlineNotifyMin: { value: 2, from: 'model' },
    });
    expect(
      resolvePrinterSettings(farm, {
        model,
        profile: { coolingMin: 45 },
        printer: { coolingMin: 0 },
      }),
    ).toMatchObject({ coolingMin: { value: 0, from: 'printer' } });
  });

  it('falls through a profile that holds nothing for the key', () => {
    expect(
      resolvePrinterSettings(
        {},
        { model: { bedLimitMm: 0.3 }, profile: { bedCheck: 'on' }, printer: {} },
      ),
    ).toMatchObject({
      bedLimitMm: { value: 0.3, from: 'model' },
      bedCheck: { value: 'on', from: 'profile' },
    });
  });

  it('gives what resolveSetting gives for each printer setting', () => {
    /** Each level's place in `SPECIFICITY`, for the sparse rule of the `resolveSettings` tests. */
    const RANK = { printer: 2, profile: 3, model: 4, location: 6, farm: 7 } as const;
    type Level = keyof typeof RANK;
    const layer = (level: Level, keep: (key: SettingKey, rank: number) => boolean) =>
      Object.fromEntries(
        PRINTER_SETTING_KEYS.filter(
          (key) => SETTINGS[key].scopes.includes(level) && keep(key, RANK[level]),
        ).map((key) => [key, `${level}:${key}`]),
      ) as Partial<Settings>;
    const everywhere = () => true;
    const sparse = (key: SettingKey, rank: number) => (SETTING_KEYS.indexOf(key) + rank) % 2 === 0;
    for (const keep of [everywhere, sparse]) {
      const farm = layer('farm', keep);
      const overrides = {
        location: layer('location', keep),
        model: layer('model', keep),
        profile: layer('profile', keep),
        printer: layer('printer', keep),
      } as PrinterOverrides;
      const values: SettingValues = {
        farm: { [FARM_TARGET]: farm },
        location: { location: overrides.location ?? {} },
        model: { model: overrides.model },
        profile: { profile: overrides.profile },
        printer: { printer: overrides.printer },
      };
      const context = { model: 'model', profile: 'profile', printer: 'printer' };
      const expected = Object.fromEntries(
        PRINTER_SETTING_KEYS.map((key) => [
          key,
          resolveSetting(
            settingDefinition(key),
            values,
            SETTINGS[key].scopes.includes('place') ? context : { ...context, location: 'location' },
          ),
        ]),
      );
      expect(resolvePrinterSettings(farm, overrides), keep.name).toEqual(expected);
    }
  });

  it('ignores an override of a setting the level may not hold', () => {
    const overrides = {
      model: { visitToleranceMin: 5 },
      profile: { clearMinS: 5 },
      printer: { notificationGroupS: 1 },
    } as unknown as Parameters<typeof resolvePrinterSettings>[1];
    expect(resolvePrinterSettings({}, overrides).coolingMin).toEqual({ value: 0, from: 'farm' });
  });
});

describe('kiosk settings (kiosk design, section 12)', () => {
  it('have the defaults from the kiosk design', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      kioskSessionDays: 14,
      kioskSize: '100',
      kioskDisplayStyle: 'cards',
      kioskDisplayPlaces: 'all',
      kioskBackToOverviewMin: 2,
      kioskScreenSaverMin: 5,
      kioskKeepAwake: 'on',
      kioskCameraLight: 'on',
    });
  });

  it('are kept at the farm and kiosk levels only', () => {
    expect(KIOSK_SETTING_KEYS).toEqual([
      'kioskSessionDays',
      'kioskSize',
      'kioskDisplayStyle',
      'kioskDisplayPlaces',
      'kioskBackToOverviewMin',
      'kioskScreenSaverMin',
      'kioskKeepAwake',
      'kioskCameraLight',
    ]);
    for (const key of KIOSK_SETTING_KEYS)
      expect(SETTINGS[key].scopes, key).toEqual(['farm', 'kiosk']);
    expect(USER_SETTING_KEYS.some((key) => key.startsWith('kiosk'))).toBe(false);
  });

  it('let a kiosk hold its own language, time zone and animations as well', () => {
    expect(KIOSK_OWN_SETTING_KEYS).toEqual([
      'language',
      'timeZone',
      'animations',
      ...KIOSK_SETTING_KEYS,
    ]);
  });

  it('check their ranges', () => {
    expect(isValidSetting('kioskSessionDays', 0)).toBe(false);
    expect(isValidSetting('kioskSessionDays', 1)).toBe(true);
    expect(isValidSetting('kioskSessionDays', 365)).toBe(true);
    expect(isValidSetting('kioskSessionDays', 366)).toBe(false);
    expect(isValidSetting('kioskSize', '150')).toBe(true);
    expect(isValidSetting('kioskSize', '110')).toBe(false);
    expect(isValidSetting('kioskSize', 150)).toBe(false);
    expect(isValidSetting('kioskBackToOverviewMin', 0)).toBe(true);
    expect(isValidSetting('kioskBackToOverviewMin', 60)).toBe(true);
    expect(isValidSetting('kioskBackToOverviewMin', 61)).toBe(false);
    expect(isValidSetting('kioskScreenSaverMin', 0)).toBe(true);
    expect(isValidSetting('kioskScreenSaverMin', 120)).toBe(true);
    expect(isValidSetting('kioskScreenSaverMin', 121)).toBe(false);
    expect(isValidSetting('kioskDisplayStyle', 'small')).toBe(true);
    expect(isValidSetting('kioskDisplayPlaces', 'first')).toBe(true);
    expect(isValidSetting('kioskKeepAwake', 'off')).toBe(true);
  });

  it('are read from a kiosk layer and never from a person layer', () => {
    const stored = { kioskSize: '150', language: 'uk', visitToleranceMin: 10, animations: 'off' };
    expect(readSettings(stored, 'kiosk')).toEqual({
      kioskSize: '150',
      language: 'uk',
      animations: 'off',
    });
    expect(readSettings(stored, 'user')).toEqual({
      language: 'uk',
      visitToleranceMin: 10,
      animations: 'off',
    });
  });

  it('take the kiosk’s own value over the farm value', () => {
    expect(effectiveSettings({ kioskSize: '125' }, { kioskSize: '150' }).kioskSize).toBe('150');
    expect(effectiveSettings({ kioskSize: '125' }, {}).kioskSize).toBe('125');
    expect(effectiveSettings({}, {}).kioskSessionDays).toBe(14);
  });
});

describe('effectiveSettings', () => {
  it('takes a personal override over the farm value over the default', () => {
    expect(
      effectiveSettings({ language: 'uk', visitToleranceMin: 30 }, { visitToleranceMin: 10 }),
    ).toEqual({ ...DEFAULT_SETTINGS, language: 'uk', visitToleranceMin: 10 });
  });

  it('takes the default for a setting only a person holds when they have none', () => {
    expect(effectiveSettings({}, {}).displaySortComputer).toBe('name:asc');
    expect(effectiveSettings({}, { displaySortComputer: 'ends:desc' }).displaySortComputer).toBe(
      'ends:desc',
    );
  });

  it('takes a personal grouping window over the farm one', () => {
    expect(effectiveSettings({}, { notificationGroupS: 120 }).notificationGroupS).toBe(120);
    expect(
      effectiveSettings({ notificationGroupS: 45 }, { notificationGroupS: 5 }).notificationGroupS,
    ).toBe(5);
  });

  it('ignores a personal value for a farm-only setting', () => {
    expect(effectiveSettings({}, { onMyWayTimeoutMin: 5 }).onMyWayTimeoutMin).toBe(30);
  });
});

describe('the clearing time range', () => {
  it('lets a person’s own shortest time raise a lower farm maximum', () => {
    // Set while the farm allowed 180 seconds; the farm later lowered its maximum to 60.
    const settings = effectiveSettings({ clearMaxS: 60 }, { clearMinS: 120 });
    expect(settings.clearMinS).toBe(120);
    expect(settings.clearMaxS).toBe(120);
  });

  it('lets a person’s own longest time lower a higher farm minimum', () => {
    const settings = effectiveSettings({ clearMinS: 45 }, { clearMaxS: 30 });
    expect(settings.clearMinS).toBe(30);
    expect(settings.clearMaxS).toBe(30);
  });

  it('keeps the shortest time when a single layer holds an inverted range', () => {
    expect(effectiveSettings({ clearMinS: 100, clearMaxS: 50 }, {})).toMatchObject({
      clearMinS: 100,
      clearMaxS: 100,
    });
  });

  it('leaves a range that holds alone', () => {
    expect(effectiveSettings({ clearMinS: 20 }, { clearMaxS: 40 })).toMatchObject({
      clearMinS: 20,
      clearMaxS: 40,
    });
  });

  it('finds an inverted range in the values a change would leave, before any resolution', () => {
    expect(clearingRangeInverted({ clearMinS: 120 }, {})).toBe(true);
    expect(clearingRangeInverted({ clearMinS: 90 }, {})).toBe(false);
    expect(clearingRangeInverted({ clearMaxS: 60 }, { clearMinS: 120 })).toBe(true);
    expect(clearingRangeInverted({ clearMaxS: 60 }, { clearMinS: 120, clearMaxS: 150 })).toBe(
      false,
    );
    expect(clearingRangeInverted({}, { clearMaxS: 10 })).toBe(true);
  });
});

describe('the scheduler settings', () => {
  it('colourMatchDeltaE defaults to 5 at farm and order', () => {
    expect(SETTINGS.colourMatchDeltaE.default).toBe(5);
    expect(SETTINGS.colourMatchDeltaE.scopes).toEqual(['farm', 'order']);
    expect(SETTINGS.colourMatchDeltaE.type).toEqual({
      kind: 'decimal',
      minimum: 0.5,
      maximum: 30,
      step: 0.5,
    });
    expect(isValidSetting('colourMatchDeltaE', 7.5)).toBe(true);
  });

  it('colourMatchDeltaE refuses 0.3 and 31', () => {
    expect(isValidSetting('colourMatchDeltaE', 0.3)).toBe(false);
    expect(isValidSetting('colourMatchDeltaE', 31)).toBe(false);
    expect(isValidSetting('colourMatchDeltaE', 7.3)).toBe(false);
  });

  it('preheatMin, startMeshMin and startCost sit on the catalog scale', () => {
    expect(SETTINGS.preheatMin.scopes).toEqual(['farm', 'model', 'profile', 'printer']);
    expect(SETTINGS.startMeshMin.scopes).toEqual(['farm', 'model', 'profile', 'printer']);
    expect(SETTINGS.startCost.scopes).toEqual(['farm', 'model', 'profile', 'printer']);
    expect(SETTINGS.startCost.default).toBe(1);
    expect(isValidSetting('startCost', 0)).toBe(false);
    expect(isValidSetting('preheatMin', 0)).toBe(false);
    expect(isValidSetting('preheatMin', 60)).toBe(true);
  });

  it('what a queue takes from a group first comes from the queue, its location, then the farm', () => {
    expect(SETTINGS.groupPick.scopes).toEqual(['farm', 'location', 'queue']);
    expect(isValidSetting('groupPick', 'least_idle')).toBe(true);
    expect(isValidSetting('groupPick', 'shortest')).toBe(false);
    const pick = (values: SettingValues) =>
      resolveSetting(settingDefinition('groupPick'), values, {
        location: 'cattery',
        queue: 'night',
      });
    const farm: SettingValues = { farm: { [FARM_TARGET]: { groupPick: 'least_idle' } } };
    const location: SettingValues = { location: { cattery: { groupPick: 'missing_part' } } };
    const queue: SettingValues = { queue: { night: { groupPick: 'least_idle' } } };
    expect(pick({})).toEqual({ value: 'missing_part', from: 'farm' });
    expect(pick(farm)).toEqual({ value: 'least_idle', from: 'farm' });
    expect(pick({ ...farm, ...location })).toEqual({ value: 'missing_part', from: 'location' });
    expect(pick({ ...farm, ...location, ...queue })).toEqual({
      value: 'least_idle',
      from: 'queue',
    });
  });

  it('keeps one spool change time, the slowest, and no wait for the shift-end answer', () => {
    expect(SETTINGS.spoolChangeMaxS.default).toBe(300);
    for (const key of [
      'spoolTitle',
      'spoolShowVendor',
      'spoolShowNumber',
      'spoolShowComment',
    ] as const) {
      expect(SETTINGS[key].scopes, key).toEqual(['farm']);
    }
    expect(isValidSetting('spoolTitle', 'colourName')).toBe(true);
    expect(isValidSetting('spoolTitle', 'vendor')).toBe(false);
    expect(SETTING_KEYS).not.toContain('spoolChangeMinS');
    expect(SETTING_KEYS).not.toContain('shiftEndWaitMin');
    expect(readSettings({ spoolChangeMinS: 120, shiftEndWaitMin: 15 }, 'farm')).toEqual({});
  });
});
