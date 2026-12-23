import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  effectiveSettings,
  FARM_TARGET,
  type FarmHooks,
  type FarmRuntime,
  isSettingKey,
  isValidSetting,
  type KlipperTextReason,
  klipperConfigProblem,
  PRINTER_SETTING_KEYS,
  type PrinterSettingKey,
  type Queue,
  resolveSettings,
  SETTINGS,
  type SettingContext,
  type SettingScope,
  type Settings,
} from '@plastic-barrel/core';
import type {
  LocationRepository,
  OverrideLevel,
  PlaceRepository,
  PrinterModelRepository,
  PrinterRecord,
  PrinterRepository,
  PrinterSettingChanges,
  QueueRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type, { type TSchema } from 'typebox';
import type { Principal } from '../auth/plugin.ts';
import { type ErrorCode, fail } from '../errors.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { announceQueues, findQueue, may, STRUCTURE } from './queues.ts';
import { settingChangeSchema, settingDescription, settingValueSchema } from './settings.ts';

/** The own value of a level: the setting's type, or null when the level has none. */
function Own(key: PrinterSettingKey, what: string) {
  return Type.Union([settingValueSchema(key, `${what}; null when it has none.`), Type.Null()]);
}

/** A level whose own values these routes show and change. */
type Level = 'location' | 'place' | 'model' | 'profile' | 'printer' | 'queue';

/** The levels each level's answer reaches, from the least specific; the farm covers the default. */
const REACH: Record<Level, readonly SettingScope[]> = {
  location: ['farm', 'location'],
  place: ['farm', 'location', 'place'],
  model: ['farm', 'model'],
  profile: ['farm', 'model', 'profile'],
  printer: ['farm', 'location', 'place', 'model', 'profile', 'printer'],
  queue: ['farm', 'location', 'queue'],
};

/** How each answer describes the value of a level it reaches. */
const OWN: Record<Level, Partial<Record<SettingScope, string>>> = {
  location: { location: 'The location’s own value' },
  place: { location: 'The value of the place’s location', place: 'The place’s own value' },
  model: { model: 'The model’s own value' },
  profile: { model: 'The value of the profile’s model', profile: 'The profile’s own value' },
  printer: {
    location: 'The value of the printer’s location',
    place: 'The value of the printer’s place; also null without a place',
    model: 'The value of the model of the printer’s profile; also null without a profile',
    profile: 'The value of the printer’s profile; also null without a profile',
    printer: 'The printer’s own value',
  },
  queue: {
    location:
      'The value of the queue’s location; for a printer’s own queue, of the printer’s location',
    queue: 'The queue’s own value',
  },
};

/** The settings a level may hold. */
function keysOf(level: Level): PrinterSettingKey[] {
  return PRINTER_SETTING_KEYS.filter((key) => SETTINGS[key].scopes.includes(level));
}

/** The levels of one setting an answer at `level` shows: those it reaches that the setting has. */
function shown(level: Level, key: PrinterSettingKey): SettingScope[] {
  return REACH[level].filter((scope) => SETTINGS[key].scopes.includes(scope));
}

/** Every setting a level may hold, from the registry; the description is the farm field's. */
function levelsBody(level: Level) {
  const fields: Record<string, TSchema> = {};
  for (const key of keysOf(level)) {
    const levels = shown(level, key);
    fields[key] = Type.Object(
      {
        value: settingValueSchema(
          key,
          level === 'model' ? 'What applies.' : `What applies to the ${level}.`,
        ),
        // `farm` stands for the default too, so a setting without a farm level still has it.
        from: Type.Union(
          [...new Set<SettingScope>(['farm', ...levels])].map((from) => Type.Literal(from)),
          { description: 'Where the value comes from; `farm` covers the default.' },
        ),
        farm: settingValueSchema(key, 'The farm value, or the default.'),
        ...Object.fromEntries(
          levels
            .filter((scope) => scope !== 'farm')
            .map((scope) => [scope, Own(key, OWN[level][scope] ?? 'The value')]),
        ),
      },
      { description: settingDescription(key) },
    );
  }
  return Type.Object(fields);
}

const BODIES: Record<Level, TSchema> = {
  location: levelsBody('location'),
  place: levelsBody('place'),
  model: levelsBody('model'),
  profile: levelsBody('profile'),
  printer: levelsBody('printer'),
  queue: levelsBody('queue'),
};

/** A value sets an override, null clears it; each level takes the settings it may hold. */
function changesBody(level: Level) {
  return Type.Object(
    Object.fromEntries(keysOf(level).map((key) => [key, settingChangeSchema(key)])),
  );
}

/** What a refused own Klipper text has on its line (F213 design 7.3). */
const KLIPPER_TEXT_REASONS: Record<KlipperTextReason, string> = {
  outside_section: 'comes before the first section',
  not_an_option: 'is no option, comment or indented continuation',
  include: 'is an [include] section',
  save_config: 'is part of the SAVE_CONFIG block',
  farm_macro: 'is a section of the farm’s own _PB_ macros',
};

/**
 * Why a body cannot be stored at the level, or null when it can. The schema checks bounds; this
 * refuses unknown keys and keys the level may not hold, which Fastify would otherwise drop, and the
 * own Klipper text from someone without `printers.klipper_config` (design 7.4).
 */
function problem(
  body: Record<string, unknown>,
  level: OverrideLevel,
  principal: Principal | null,
): { status: 400 | 403; body: { error: string; code: ErrorCode } } | null {
  const refuse = (status: 400 | 403, error: { error: string; code: ErrorCode }) => ({
    status,
    body: error,
  });
  for (const [key, value] of Object.entries(body)) {
    if (!isSettingKey(key)) return refuse(400, fail('unknown_setting', `Unknown setting ${key}`));
    if (!SETTINGS[key].scopes.includes(level)) {
      return refuse(400, fail('not_overridable_setting', `${key} cannot be set for a ${level}`));
    }
    if (
      key === 'klipperConfigText' &&
      principal?.permissions.has('printers.klipper_config') !== true
    ) {
      return refuse(403, fail('missing_permission', 'Missing permission printers.klipper_config'));
    }
    if (value !== null && !isValidSetting(key, value)) {
      const text = typeof value === 'string' && key === 'klipperConfigText';
      const found = text ? klipperConfigProblem(value) : null;
      const why =
        found === null ? '' : `: line ${found.line} ${KLIPPER_TEXT_REASONS[found.reason]}`;
      return refuse(400, fail('invalid_setting', `Invalid value for ${key}${why}`));
    }
  }
  return null;
}

/**
 * The own values of a location, a place, a queue, a printer model, a printer profile and a printer,
 * for the settings each may override (ADR 0013, ADR 0027), with the farm values and what applies, so
 * no client merges levels itself. A printer resolves along its own value, its profile's, its profile's model's, the farm's.
 */
export function settingOverrideRoutes(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    printers: PrinterRepository;
    models: PrinterModelRepository;
    places: PlaceRepository;
    locations: LocationRepository;
    queues: Pick<QueueRepository, 'get'>;
    settings: SettingsService;
    hooks: FarmHooks;
    onHookError: (error: unknown, tap: string) => void;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const PrinterNotFound = fail('printer_not_found', 'No such printer');
  const ModelNotFound = fail('model_not_found', 'No such printer model');
  const ProfileNotFound = fail('profile_not_found', 'No such printer profile');
  const PlaceNotFound = fail('place_not_found', 'No such place');
  const LocationNotFound = fail('location_not_found', 'No such location');
  const QueueNotFound = fail('queue_not_found', 'No such queue');

  /**
   * What applies at `level` for each setting it may hold, where it comes from, the farm value and
   * the value at every other level the context reaches.
   */
  async function answer(level: Level, context: SettingContext) {
    const values = await deps.settings.valuesFor(context);
    // The farm layer with the defaults filled in, so the farm always has a value to show.
    values.farm = { [FARM_TARGET]: effectiveSettings(await deps.settings.farm(), {}) };
    const farm = values.farm[FARM_TARGET] as Settings;
    const keys = keysOf(level);
    const resolved = resolveSettings(keys, values, context);
    const result: Record<string, unknown> = {};
    for (const key of keys) {
      const own: Record<string, unknown> = {};
      for (const scope of shown(level, key)) {
        if (scope === 'farm') continue;
        const target = context[scope as keyof SettingContext];
        own[scope] = target === undefined ? null : (values[scope]?.[target]?.[key] ?? null);
      }
      result[key] = {
        ...resolved[key],
        farm: farm[key],
        ...own,
      };
    }
    return result as never;
  }

  async function printerAnswer(printer: PrinterRecord) {
    return answer('printer', {
      printer: printer.id,
      ...(printer.place === null ? {} : { place: printer.place.id }),
      location: printer.location.id,
      ...(printer.profileId === null ? {} : { profile: printer.profileId }),
      ...(printer.modelId === null ? {} : { model: printer.modelId }),
    });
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
        response: { 200: BODIES.printer, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const printer = await deps.printers.get(request.params.id);
      if (printer === null) return reply.code(404).send(PrinterNotFound);
      return printerAnswer(printer);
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
        body: changesBody('printer'),
        response: { 200: BODIES.printer, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const refused = problem(request.body, 'printer', request.principal);
      if (refused !== null) return reply.code(refused.status).send(refused.body);
      const printer = await deps.printers.get(request.params.id);
      if (printer === null) return reply.code(404).send(PrinterNotFound);
      await deps.settings.setOverrides(
        'printer',
        printer.id,
        request.body as PrinterSettingChanges,
      );
      await deps.farm.refresh(printer.id);
      return printerAnswer(printer);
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
        response: { 200: BODIES.model, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const model = await deps.models.getModel(request.params.id);
      if (model === null) return reply.code(404).send(ModelNotFound);
      return answer('model', { model: model.id });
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
        body: changesBody('model'),
        response: { 200: BODIES.model, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const refused = problem(request.body, 'model', request.principal);
      if (refused !== null) return reply.code(refused.status).send(refused.body);
      const model = await deps.models.getModel(request.params.id);
      if (model === null) return reply.code(404).send(ModelNotFound);
      await deps.settings.setOverrides('model', model.id, request.body as PrinterSettingChanges);
      await deps.farm.refreshAll();
      return answer('model', { model: model.id });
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
        response: { 200: BODIES.profile, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const profile = await deps.models.getProfile(request.params.id);
      if (profile === null) return reply.code(404).send(ProfileNotFound);
      return answer('profile', { profile: profile.id, model: profile.modelId });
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
        body: changesBody('profile'),
        response: { 200: BODIES.profile, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const refused = problem(request.body, 'profile', request.principal);
      if (refused !== null) return reply.code(refused.status).send(refused.body);
      const profile = await deps.models.getProfile(request.params.id);
      if (profile === null) return reply.code(404).send(ProfileNotFound);
      await deps.settings.setOverrides(
        'profile',
        profile.id,
        request.body as PrinterSettingChanges,
      );
      await deps.farm.refreshAll();
      return answer('profile', { profile: profile.id, model: profile.modelId });
    },
  );

  api.get(
    '/api/settings/location/:id',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['locations'],
        description:
          'The settings a location may hold for the printers there (ADR 0013): the location’s ' +
          'own value, the farm value and which applies. A place’s or a printer’s own value wins ' +
          'over both.',
        params: IdParams,
        response: { 200: BODIES.location, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const location = await deps.locations.get(request.params.id);
      if (location === null) return reply.code(404).send(LocationNotFound);
      return answer('location', { location: location.id });
    },
  );

  api.put(
    '/api/settings/location/:id',
    {
      config: { permission: ['locations.manage', 'settings.manage'] },
      schema: {
        tags: ['locations'],
        description:
          'Changes the location’s own values, for every printer there; needs `locations.manage` ' +
          'or `settings.manage`. Keys left out keep their value; null clears one, so the farm ' +
          'value applies again. Other settings are refused (`not_overridable_setting`). The ' +
          'ranges are the farm setting’s.',
        params: IdParams,
        body: changesBody('location'),
        response: { 200: BODIES.location, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const refused = problem(request.body, 'location', request.principal);
      if (refused !== null) return reply.code(refused.status).send(refused.body);
      const location = await deps.locations.get(request.params.id);
      if (location === null) return reply.code(404).send(LocationNotFound);
      await deps.settings.setOverrides(
        'location',
        location.id,
        request.body as PrinterSettingChanges,
      );
      await deps.farm.refreshAll();
      return answer('location', { location: location.id });
    },
  );

  api.get(
    '/api/settings/place/:id',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags: ['places'],
        description:
          'The settings a place may hold for its printers (ADR 0013): the place’s own value, its ' +
          'location’s, the farm value and which applies. A printer’s own value wins over all of them.',
        params: IdParams,
        response: { 200: BODIES.place, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const place = await deps.places.get(request.params.id);
      if (place === null) return reply.code(404).send(PlaceNotFound);
      return answer('place', { place: place.id, location: place.locationId });
    },
  );

  api.put(
    '/api/settings/place/:id',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags: ['places'],
        description:
          'Changes the place’s own values, for every printer in it. Keys left out keep their ' +
          'value; null clears one, so the location’s or the farm value applies again. Other ' +
          'settings are refused (`not_overridable_setting`). The ranges are the farm setting’s.',
        params: IdParams,
        body: changesBody('place'),
        response: { 200: BODIES.place, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const refused = problem(request.body, 'place', request.principal);
      if (refused !== null) return reply.code(refused.status).send(refused.body);
      const place = await deps.places.get(request.params.id);
      if (place === null) return reply.code(404).send(PlaceNotFound);
      await deps.settings.setOverrides('place', place.id, request.body as PrinterSettingChanges);
      await deps.farm.refreshAll();
      return answer('place', { place: place.id, location: place.locationId });
    },
  );

  /** A location's queue reaches its location, a printer's own queue the printer's. */
  async function queueAnswer(queue: Queue) {
    const { owner } = queue;
    const location =
      owner.kind === 'location' ? owner.id : (await deps.printers.get(owner.id))?.location.id;
    return answer('queue', { queue: queue.id, ...(location === undefined ? {} : { location }) });
  }

  api.get(
    '/api/settings/queue/:id',
    {
      config: { permission: 'queues.view' },
      schema: {
        tags: ['queues'],
        description:
          'The settings a queue may hold (ADR 0027): the queue’s own value, its location’s, the ' +
          'farm value and which applies. A printer’s own queue takes the values of the printer’s ' +
          'location.',
        params: IdParams,
        response: { 200: BODIES.queue, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const queue = await findQueue(deps.queues, request.params.id);
      if (queue === null) return reply.code(404).send(QueueNotFound);
      return queueAnswer(queue);
    },
  );

  api.put(
    '/api/settings/queue/:id',
    {
      config: { permission: STRUCTURE },
      schema: {
        tags: ['queues'],
        description:
          'Changes the queue’s own values; whoever may change the queue may change them. Keys left ' +
          'out keep their value; null clears one, so the location’s or the farm value applies ' +
          'again. Other settings are refused (`not_overridable_setting`). 409 `manual_fixed` for ' +
          'the Manual queue.',
        params: IdParams,
        body: changesBody('queue'),
        response: {
          200: BODIES.queue,
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const queue = await findQueue(deps.queues, request.params.id);
      if (queue === null) return reply.code(404).send(QueueNotFound);
      if (!may(request, queue.owner, 'structure')) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'Missing permission for this queue'));
      }
      const refused = problem(request.body, 'queue', request.principal);
      if (refused !== null) return reply.code(refused.status).send(refused.body);
      if (queue.preset === 'manual') {
        return reply.code(409).send(fail('manual_fixed', 'The Manual queue cannot be changed'));
      }
      await deps.settings.setOverrides('queue', queue.id, request.body as PrinterSettingChanges);
      await announceQueues(deps.hooks, [queue.id], deps.onHookError);
      return queueAnswer(queue);
    },
  );
}
