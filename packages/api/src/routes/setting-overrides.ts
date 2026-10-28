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
import Type from 'typebox';
import { type ErrorCode, fail } from '../errors.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';

function bounds(key: PrinterSettingKey): { minimum: number; maximum: number } {
  const type = SETTINGS[key].type;
  if (type.kind !== 'integer') throw new Error(`${key} is not an integer setting`);
  return { minimum: type.minimum, maximum: type.maximum };
}

const DESCRIPTIONS: Record<PrinterSettingKey, string> = {
  coolingMin:
    'How long a plate cools after a print ends before it is ready to clear, in minutes; 0 means no cooling.',
  offlineNotifyMin:
    'How long the printer must stay unreachable before it is reported offline, in minutes; 0 reports it at once. A printer that comes back sooner is reported neither offline nor online.',
};

const Minutes = (key: PrinterSettingKey) => Type.Integer(bounds(key));
const Own = (key: PrinterSettingKey, what: string) =>
  Type.Union([Minutes(key), Type.Null()], { description: `${what}; null when it has none.` });

function modelLevels(key: PrinterSettingKey) {
  return Type.Object(
    {
      value: Type.Integer({ description: 'What applies.' }),
      from: Type.Union([Type.Literal('farm'), Type.Literal('model')], {
        description: 'Where the value comes from; `farm` covers the default.',
      }),
      farm: Type.Integer({ description: 'The farm value, or the default.' }),
      model: Own(key, 'The model’s own value'),
    },
    { description: DESCRIPTIONS[key] },
  );
}

function printerLevels(key: PrinterSettingKey) {
  return Type.Object(
    {
      value: Type.Integer({ description: 'What applies to the printer.' }),
      from: Type.Union([Type.Literal('farm'), Type.Literal('model'), Type.Literal('printer')], {
        description: 'Where the value comes from; `farm` covers the default.',
      }),
      farm: Type.Integer({ description: 'The farm value, or the default.' }),
      model: Own(
        key,
        'The value of the model of the printer’s profile; also null without a profile',
      ),
      printer: Own(key, 'The printer’s own value'),
    },
    { description: DESCRIPTIONS[key] },
  );
}

const ModelSettingsBody = Type.Object({
  coolingMin: modelLevels('coolingMin'),
  offlineNotifyMin: modelLevels('offlineNotifyMin'),
});
const PrinterSettingsBody = Type.Object({
  coolingMin: printerLevels('coolingMin'),
  offlineNotifyMin: printerLevels('offlineNotifyMin'),
});

/** A value sets an override, null clears it. `type: [x, 'null']` for the reason in settings.ts. */
const nullableMinutes = (key: PrinterSettingKey) =>
  Type.Optional(
    Type.Unsafe<number | null>({
      type: ['integer', 'null'],
      ...bounds(key),
      description: `${DESCRIPTIONS[key]} Null clears the override, so the next level up applies.`,
    }),
  );
const OverrideChanges = Type.Object({
  coolingMin: nullableMinutes('coolingMin'),
  offlineNotifyMin: nullableMinutes('offlineNotifyMin'),
});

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
 * A printer model's and a printer's own values of the settings they may override (ADR 0013), with
 * the farm values and what applies, so no client merges levels itself. A printer resolves along
 * its own value, its model's (through its profile), the farm's.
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

  async function farmValues(): Promise<Settings> {
    return effectiveSettings(await deps.settings.farm(), {});
  }

  async function printerAnswer(id: string, modelId: string | null) {
    const farm = await farmValues();
    const overrides: PrinterOverrides = {
      model: modelId === null ? {} : await deps.settings.overrides('model', modelId),
      printer: await deps.settings.overrides('printer', id),
    };
    const resolved = resolvePrinterSettings(farm, overrides);
    const result: Record<string, unknown> = {};
    for (const key of PRINTER_SETTING_KEYS) {
      result[key] = {
        ...resolved[key],
        farm: farm[key],
        model: overrides.model[key] ?? null,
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

  api.get(
    '/api/printers/:id/settings',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['printers'],
        description:
          'The settings a printer may override (`coolingMin`, `offlineNotifyMin`): what applies, ' +
          'where it comes from, and the value at each level. The printer’s own value wins, then ' +
          'the value of its profile’s model, then the farm value (`GET /api/settings`).',
        params: IdParams,
        response: { 200: PrinterSettingsBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const printer = await deps.printers.get(request.params.id);
      if (printer === null) return reply.code(404).send(PrinterNotFound);
      return printerAnswer(printer.id, printer.modelId);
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
          'the model’s or the farm value applies again. Other settings are refused ' +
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
      return printerAnswer(printer.id, printer.modelId);
    },
  );

  api.get(
    '/api/printer-models/:id/settings',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['printer models'],
        description:
          'The settings a printer model may override for its printers (`coolingMin`, ' +
          '`offlineNotifyMin`): the model’s own value, the farm value and which applies. A ' +
          'printer’s own value wins over both (`GET /api/printers/{id}/settings`).',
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
}
