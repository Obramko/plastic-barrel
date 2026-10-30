import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  effectiveSettings,
  type FarmRuntime,
  isSettingKey,
  isValidSetting,
  NO_OVERRIDES,
  PRINTER_SETTING_KEYS,
  type PrinterOverrides,
  type PrinterSettingKey,
  resolvePrinterSettings,
  SETTINGS,
  type Settings,
} from '@plastic-barrel/core';
import type {
  OverrideLevel,
  PrinterModelRepository,
  PrinterRepository,
  PrinterSettingChanges,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type, { type TSchema } from 'typebox';
import { type ErrorCode, fail } from '../errors.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { settingChangeSchema, settingDescription, settingValueSchema } from './settings.ts';

/** The own value of a level: the setting's type, or null when the level has none. */
function Own(key: PrinterSettingKey, what: string) {
  return Type.Union([settingValueSchema(key, `${what}; null when it has none.`), Type.Null()]);
}

/** Where a value can come from at each level, from the least to the most specific. */
const FROM = {
  model: ['farm', 'model'],
  profile: ['farm', 'model', 'profile'],
  printer: ['farm', 'model', 'profile', 'printer'],
} as const;

/** Every setting a model, a profile or a printer may hold, from the registry; the description is the farm field's. */
function levelsBody(level: 'model' | 'profile' | 'printer') {
  const fields: Record<string, TSchema> = {};
  for (const key of PRINTER_SETTING_KEYS) {
    const lower = level !== 'model';
    fields[key] = Type.Object(
      {
        value: settingValueSchema(
          key,
          level === 'model' ? 'What applies.' : `What applies to the ${level}.`,
        ),
        from: Type.Union(
          FROM[level].map((from) => Type.Literal(from)),
          { description: 'Where the value comes from; `farm` covers the default.' },
        ),
        farm: settingValueSchema(key, 'The farm value, or the default.'),
        model: Own(
          key,
          level === 'model'
            ? 'The model’s own value'
            : level === 'profile'
              ? 'The value of the profile’s model'
              : 'The value of the model of the printer’s profile; also null without a profile',
        ),
        ...(lower
          ? {
              profile: Own(
                key,
                level === 'profile'
                  ? 'The profile’s own value'
                  : 'The value of the printer’s profile; also null without a profile',
              ),
            }
          : {}),
        ...(level === 'printer' ? { printer: Own(key, 'The printer’s own value') } : {}),
      },
      { description: settingDescription(key) },
    );
  }
  return Type.Object(fields);
}

const ModelSettingsBody = levelsBody('model');
const ProfileSettingsBody = levelsBody('profile');
const PrinterSettingsBody = levelsBody('printer');

/** A value sets an override, null clears it. */
const OverrideChanges = Type.Object(
  Object.fromEntries(PRINTER_SETTING_KEYS.map((key) => [key, settingChangeSchema(key)])),
);

/**
 * Why a body cannot be stored at the level, or null when it can. The schema checks bounds; this
 * refuses unknown keys and keys the level may not hold, which Fastify would otherwise drop.
 */
function problem(
  body: Record<string, unknown>,
  level: OverrideLevel,
): { error: string; code: ErrorCode } | null {
  for (const [key, value] of Object.entries(body)) {
    if (!isSettingKey(key)) return fail('unknown_setting', `Unknown setting ${key}`);
    if (!SETTINGS[key].scopes.includes(level)) {
      return fail('not_overridable_setting', `${key} cannot be set for a ${level}`);
    }
    if (value !== null && !isValidSetting(key, value)) {
      return fail('invalid_setting', `Invalid value for ${key}`);
    }
  }
  return null;
}

/**
 * A printer model's, a printer profile's and a printer's own values of the settings they may
 * override (ADR 0013), with the farm values and what applies, so no client merges levels itself. A
 * printer resolves along its own value, its profile's, its profile's model's, the farm's.
 */
export function settingOverrideRoutes(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    printers: PrinterRepository;
    models: PrinterModelRepository;
    settings: SettingsService;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const PrinterNotFound = fail('printer_not_found', 'No such printer');
  const ModelNotFound = fail('model_not_found', 'No such printer model');
  const ProfileNotFound = fail('profile_not_found', 'No such printer profile');

  async function farmValues(): Promise<Settings> {
    return effectiveSettings(await deps.settings.farm(), {});
  }

  async function printerAnswer(id: string, modelId: string | null, profileId: string | null) {
    const farm = await farmValues();
    const overrides: PrinterOverrides = {
      model: modelId === null ? {} : await deps.settings.overrides('model', modelId),
      profile: profileId === null ? {} : await deps.settings.overrides('profile', profileId),
      printer: await deps.settings.overrides('printer', id),
    };
    const resolved = resolvePrinterSettings(farm, overrides);
    const result: Record<string, unknown> = {};
    for (const key of PRINTER_SETTING_KEYS) {
      result[key] = {
        ...resolved[key],
        farm: farm[key],
        model: overrides.model[key] ?? null,
        profile: overrides.profile[key] ?? null,
        printer: overrides.printer[key] ?? null,
      };
    }
    return result as never;
  }

  async function modelAnswer(id: string) {
    const farm = await farmValues();
    const model = await deps.settings.overrides('model', id);
    const resolved = resolvePrinterSettings(farm, { ...NO_OVERRIDES, model });
    const result: Record<string, unknown> = {};
    for (const key of PRINTER_SETTING_KEYS) {
      result[key] = { ...resolved[key], farm: farm[key], model: model[key] ?? null };
    }
    return result as never;
  }

  async function profileAnswer(id: string, modelId: string) {
    const farm = await farmValues();
    const model = await deps.settings.overrides('model', modelId);
    const profile = await deps.settings.overrides('profile', id);
    const resolved = resolvePrinterSettings(farm, { ...NO_OVERRIDES, model, profile });
    const result: Record<string, unknown> = {};
    for (const key of PRINTER_SETTING_KEYS) {
      result[key] = {
        ...resolved[key],
        farm: farm[key],
        model: model[key] ?? null,
        profile: profile[key] ?? null,
      };
    }
    return result as never;
  }

  api.get(
    '/api/printers/:id/settings',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['printers'],
        description:
          'The settings a printer may override (every catalog setting): what applies, ' +
          'where it comes from, and the value at each level. The printer’s own value wins, then ' +
          'its profile’s, then its profile’s model’s, then the farm value (`GET /api/settings`).',
        params: IdParams,
        response: { 200: PrinterSettingsBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const printer = await deps.printers.get(request.params.id);
      if (printer === null) return reply.code(404).send(PrinterNotFound);
      return printerAnswer(printer.id, printer.modelId, printer.profileId);
    },
  );

  api.put(
    '/api/printers/:id/settings',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags: ['printers'],
        description:
          'Changes the printer’s own values. Keys left out keep their value; null clears one, so ' +
          'the profile’s, the model’s or the farm value applies again. Other settings are refused ' +
          '(`not_overridable_setting`). The ranges are the farm setting’s.',
        params: IdParams,
        body: OverrideChanges,
        response: { 200: PrinterSettingsBody, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const refused = problem(request.body, 'printer');
      if (refused !== null) return reply.code(400).send(refused);
      const printer = await deps.printers.get(request.params.id);
      if (printer === null) return reply.code(404).send(PrinterNotFound);
      await deps.settings.setOverrides(
        'printer',
        printer.id,
        request.body as PrinterSettingChanges,
      );
      await deps.farm.refresh(printer.id);
      return printerAnswer(printer.id, printer.modelId, printer.profileId);
    },
  );

  api.get(
    '/api/printer-models/:id/settings',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['printer models'],
        description:
          'The settings a printer model may override for its printers (every catalog setting): ' +
          'the model’s own value, the farm value and which applies. A profile’s or a printer’s ' +
          'own value wins over both (`GET /api/printer-profiles/{id}/settings`, ' +
          '`GET /api/printers/{id}/settings`).',
        params: IdParams,
        response: { 200: ModelSettingsBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const model = await deps.models.getModel(request.params.id);
      if (model === null) return reply.code(404).send(ModelNotFound);
      return modelAnswer(model.id);
    },
  );

  api.put(
    '/api/printer-models/:id/settings',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags: ['printer models'],
        description:
          'Changes the model’s own values, for every printer with one of its profiles. Keys left ' +
          'out keep their value; null clears one, so the farm value applies again. Other settings ' +
          'are refused (`not_overridable_setting`). The ranges are the farm setting’s.',
        params: IdParams,
        body: OverrideChanges,
        response: { 200: ModelSettingsBody, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const refused = problem(request.body, 'model');
      if (refused !== null) return reply.code(400).send(refused);
      const model = await deps.models.getModel(request.params.id);
      if (model === null) return reply.code(404).send(ModelNotFound);
      await deps.settings.setOverrides('model', model.id, request.body as PrinterSettingChanges);
      await deps.farm.refreshAll();
      return modelAnswer(model.id);
    },
  );

  api.get(
    '/api/printer-profiles/:id/settings',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['printer models'],
        description:
          'The settings a printer profile may override for its printers (every catalog setting): ' +
          'the profile’s own value, its model’s, the farm value and which applies. A printer’s ' +
          'own value wins over all of them (`GET /api/printers/{id}/settings`).',
        params: IdParams,
        response: { 200: ProfileSettingsBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const profile = await deps.models.getProfile(request.params.id);
      if (profile === null) return reply.code(404).send(ProfileNotFound);
      return profileAnswer(profile.id, profile.modelId);
    },
  );

  api.put(
    '/api/printer-profiles/:id/settings',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags: ['printer models'],
        description:
          'Changes the profile’s own values, for every printer with this profile. Keys left out ' +
          'keep their value; null clears one, so the model’s or the farm value applies again. ' +
          'Other settings are refused (`not_overridable_setting`). The ranges are the farm ' +
          'setting’s.',
        params: IdParams,
        body: OverrideChanges,
        response: { 200: ProfileSettingsBody, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const refused = problem(request.body, 'profile');
      if (refused !== null) return reply.code(400).send(refused);
      const profile = await deps.models.getProfile(request.params.id);
      if (profile === null) return reply.code(404).send(ProfileNotFound);
      await deps.settings.setOverrides(
        'profile',
        profile.id,
        request.body as PrinterSettingChanges,
      );
      await deps.farm.refreshAll();
      return profileAnswer(profile.id, profile.modelId);
    },
  );
}
