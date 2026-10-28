import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  clearingRangeInverted,
  effectiveSettings,
  isSettingKey,
  isValidSetting,
  LANGUAGES,
  SETTINGS,
  type SettingKey,
  type SettingScope,
  type Settings,
  type UserSettingKey,
} from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { type ErrorCode, fail } from '../errors.ts';
import { ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';

function bounds(key: SettingKey): { minimum: number; maximum: number } {
  const type = SETTINGS[key].type;
  if (type.kind !== 'integer') throw new Error(`${key} is not an integer setting`);
  return { minimum: type.minimum, maximum: type.maximum };
}

interface Field {
  type: 'string' | 'integer';
  enum?: readonly string[];
  [keyword: string]: unknown;
}

const USER_FIELDS = {
  language: { type: 'string', enum: LANGUAGES },
  timeZone: {
    type: 'string',
    minLength: 1,
    maxLength: 64,
    description: 'An IANA time zone name, such as `Europe/Paris` or `UTC`.',
  },
  visitToleranceMin: {
    type: 'integer',
    ...bounds('visitToleranceMin'),
    description: 'How long a visit may wait for more printers to finish, in minutes.',
  },
  visitIntervalMin: {
    type: 'integer',
    ...bounds('visitIntervalMin'),
    description:
      'The shortest time between two visits a person is called for, in minutes; 0 means no limit. It never moves when a person can go.',
  },
  visitIdleAllowance: {
    type: 'integer',
    ...bounds('visitIdleAllowance'),
    description:
      'How many printers may stand idle before anyone is called; a call needs more. 0 calls for every printer. It never moves when a person can go.',
  },
  clearMinS: {
    type: 'integer',
    ...bounds('clearMinS'),
    description:
      'The shortest time a person takes to clear one printer, in seconds. A visit can start this much earlier for each of its printers already waiting, so the last print ends while the person clears the others. At most `clearMaxS` (`clearing_range_inverted`).',
  },
  clearMaxS: {
    type: 'integer',
    ...bounds('clearMaxS'),
    description:
      'The longest time a person takes to clear one printer, in seconds. Kept for the scheduler, which will plan starts within a round with it; nothing uses it yet.',
  },
} satisfies Record<UserSettingKey, Field>;
const FARM_FIELDS = {
  ...USER_FIELDS,
  telegramGroupS: {
    type: 'integer',
    ...bounds('telegramGroupS'),
    description:
      'How long notifications are collected into one message in every linked chat, in seconds.',
  },
  hostTemperatureLimitC: {
    type: 'integer',
    ...bounds('hostTemperatureLimitC'),
    description:
      "A printer's host board counts as overheating from this temperature, in °C (`printer_warning`).",
  },
  mcuTemperatureLimitC: {
    type: 'integer',
    ...bounds('mcuTemperatureLimitC'),
    description:
      "A printer's MCU board counts as overheating from this temperature, in °C (`printer_warning`).",
  },
  onMyWayTimeoutMin: {
    type: 'integer',
    ...bounds('onMyWayTimeoutMin'),
    description:
      'How long a person who said they are on their way (`POST /api/visit/on-my-way`) has to record a visit before everyone is reminded again, in minutes.',
  },
  configBackupIntervalH: {
    type: 'integer',
    ...bounds('configBackupIntervalH'),
    description:
      "How often each connected printer's configuration files are backed up, in hours. A printer is also backed up whenever it connects.",
  },
  configBackupKeepVersions: {
    type: 'integer',
    ...bounds('configBackupKeepVersions'),
    description:
      'How many versions of each configuration file the backups keep; the next backup deletes older ones.',
  },
  coolingMin: {
    type: 'integer',
    ...bounds('coolingMin'),
    description:
      'How long a plate cools after a print ends before it is ready to clear, in minutes; 0 means no cooling. The next visit and its reminders count a printer as ready once it has cooled (`coolingUntil` on the printer).',
  },
  offlineNotifyMin: {
    type: 'integer',
    ...bounds('offlineNotifyMin'),
    description:
      'How long a printer must stay unreachable before it is reported offline, in minutes; 0 reports it at once. A printer that comes back sooner is reported neither offline nor online.',
  },
} satisfies Record<SettingKey, Field>;

function field<K extends SettingKey>(definition: Field) {
  const { enum: values, ...rest } = definition;
  return Type.Unsafe<Settings[K]>(values === undefined ? rest : { ...rest, enum: [...values] });
}

/**
 * A field that also takes null. `type: [x, 'null']` rather than anyOf: Fastify coerces types, and
 * an anyOf would turn null into 0 for a number, or 0 into null. Null therefore reaches the handler,
 * which clears an override or refuses it for a farm value.
 */
function nullable<K extends SettingKey>(definition: Field) {
  const { enum: values, ...rest } = definition;
  return Type.Optional(
    Type.Unsafe<Settings[K] | null>({
      ...rest,
      type: [definition.type, 'null'],
      ...(values === undefined ? {} : { enum: [...values, null] }),
    }),
  );
}

const AllSettings = Type.Object({
  language: field<'language'>(FARM_FIELDS.language),
  timeZone: field<'timeZone'>(FARM_FIELDS.timeZone),
  visitToleranceMin: field<'visitToleranceMin'>(FARM_FIELDS.visitToleranceMin),
  visitIntervalMin: field<'visitIntervalMin'>(FARM_FIELDS.visitIntervalMin),
  visitIdleAllowance: field<'visitIdleAllowance'>(FARM_FIELDS.visitIdleAllowance),
  clearMinS: field<'clearMinS'>(FARM_FIELDS.clearMinS),
  clearMaxS: field<'clearMaxS'>(FARM_FIELDS.clearMaxS),
  telegramGroupS: field<'telegramGroupS'>(FARM_FIELDS.telegramGroupS),
  hostTemperatureLimitC: field<'hostTemperatureLimitC'>(FARM_FIELDS.hostTemperatureLimitC),
  mcuTemperatureLimitC: field<'mcuTemperatureLimitC'>(FARM_FIELDS.mcuTemperatureLimitC),
  onMyWayTimeoutMin: field<'onMyWayTimeoutMin'>(FARM_FIELDS.onMyWayTimeoutMin),
  configBackupIntervalH: field<'configBackupIntervalH'>(FARM_FIELDS.configBackupIntervalH),
  configBackupKeepVersions: field<'configBackupKeepVersions'>(FARM_FIELDS.configBackupKeepVersions),
  coolingMin: field<'coolingMin'>(FARM_FIELDS.coolingMin),
  offlineNotifyMin: field<'offlineNotifyMin'>(FARM_FIELDS.offlineNotifyMin),
});
/** Settings only the farm has; a person cannot override them. */
const FARM_ONLY = [
  'telegramGroupS',
  'hostTemperatureLimitC',
  'mcuTemperatureLimitC',
  'onMyWayTimeoutMin',
  'configBackupIntervalH',
  'configBackupKeepVersions',
  'coolingMin',
  'offlineNotifyMin',
] as const;
const Overrides = Type.Partial(Type.Omit(AllSettings, FARM_ONLY));
const SettingsBody = Type.Object({
  farm: AllSettings,
  mine: Overrides,
  effective: AllSettings,
});

const FarmChanges = Type.Object({
  language: nullable<'language'>(FARM_FIELDS.language),
  timeZone: nullable<'timeZone'>(FARM_FIELDS.timeZone),
  visitToleranceMin: nullable<'visitToleranceMin'>(FARM_FIELDS.visitToleranceMin),
  visitIntervalMin: nullable<'visitIntervalMin'>(FARM_FIELDS.visitIntervalMin),
  visitIdleAllowance: nullable<'visitIdleAllowance'>(FARM_FIELDS.visitIdleAllowance),
  clearMinS: nullable<'clearMinS'>(FARM_FIELDS.clearMinS),
  clearMaxS: nullable<'clearMaxS'>(FARM_FIELDS.clearMaxS),
  telegramGroupS: nullable<'telegramGroupS'>(FARM_FIELDS.telegramGroupS),
  hostTemperatureLimitC: nullable<'hostTemperatureLimitC'>(FARM_FIELDS.hostTemperatureLimitC),
  mcuTemperatureLimitC: nullable<'mcuTemperatureLimitC'>(FARM_FIELDS.mcuTemperatureLimitC),
  onMyWayTimeoutMin: nullable<'onMyWayTimeoutMin'>(FARM_FIELDS.onMyWayTimeoutMin),
  configBackupIntervalH: nullable<'configBackupIntervalH'>(FARM_FIELDS.configBackupIntervalH),
  configBackupKeepVersions: nullable<'configBackupKeepVersions'>(
    FARM_FIELDS.configBackupKeepVersions,
  ),
  coolingMin: nullable<'coolingMin'>(FARM_FIELDS.coolingMin),
  offlineNotifyMin: nullable<'offlineNotifyMin'>(FARM_FIELDS.offlineNotifyMin),
});
const OverrideChanges = Type.Omit(FarmChanges, FARM_ONLY);

/**
 * Why a body cannot be stored, or null when it can. The schema checks types and bounds; this also
 * refuses unknown keys (Fastify would drop them silently), keys of another scope and values the
 * schema cannot express, such as an unknown time zone.
 */
function problem(
  body: Record<string, unknown>,
  scope: SettingScope,
): { error: string; code: ErrorCode } | null {
  for (const [key, value] of Object.entries(body)) {
    if (!isSettingKey(key)) return fail('unknown_setting', `Unknown setting ${key}`);
    if (!SETTINGS[key].scopes.includes(scope)) {
      return fail('farm_only_setting', `${key} is set for the whole farm only`);
    }
    if (value === null && scope === 'user') continue;
    if (!isValidSetting(key, value)) return fail('invalid_setting', `Invalid value for ${key}`);
  }
  return null;
}

/** Whether the body sets or clears either end of the clearing time range. */
function touchesClearingRange(body: Record<string, unknown>): boolean {
  return 'clearMinS' in body || 'clearMaxS' in body;
}

/** A layer with the body applied: a value replaces the stored one, null removes it. */
function withChanges(stored: Partial<Settings>, body: Record<string, unknown>): Partial<Settings> {
  const result: Record<string, unknown> = { ...stored };
  for (const [key, value] of Object.entries(body)) {
    if (value === null) delete result[key];
    else result[key] = value;
  }
  return result as Partial<Settings>;
}

const INVERTED = fail(
  'clearing_range_inverted',
  'The shortest clearing time (clearMinS) would be longer than the longest (clearMaxS)',
);

/**
 * Settings with a farm default and a personal override (spec 9.4a, ADR 0011). Every answer carries
 * the farm values, the caller's overrides and the effective values, so clients never merge layers.
 */
export function settingsRoutes(app: FastifyInstance, deps: { settings: SettingsService }): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['settings'];

  async function answer(userId: string) {
    const farm = await deps.settings.farm();
    const mine = await deps.settings.mine(userId);
    return { farm: effectiveSettings(farm, {}), mine, effective: effectiveSettings(farm, mine) };
  }

  api.get(
    '/api/settings',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'The farm values, your own overrides and what applies to you. An API token reads its ' +
          'owner’s settings.',
        response: { 200: SettingsBody },
      },
    },
    async (request) => answer(request.principal?.userId ?? ''),
  );

  api.put(
    '/api/settings/farm',
    {
      config: { permission: 'settings.manage' },
      schema: {
        tags,
        description:
          'Changes farm values. Keys left out keep their value; a farm value cannot be cleared, ' +
          'so null is refused. A change of `clearMinS` or `clearMaxS` that leaves the shortest ' +
          'clearing time above the longest is refused (`clearing_range_inverted`); a person whose ' +
          'own value it inverts keeps theirs, and the other end moves to it in their effective ' +
          'settings.',
        body: FarmChanges,
        response: { 200: SettingsBody, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const refused = problem(request.body, 'farm');
      if (refused !== null) return reply.code(400).send(refused);
      if (
        touchesClearingRange(request.body) &&
        clearingRangeInverted(withChanges(await deps.settings.farm(), request.body), {})
      ) {
        return reply.code(400).send(INVERTED);
      }
      // problem() refused every null above.
      await deps.settings.setFarm(request.body as Partial<Settings>);
      return answer(request.principal?.userId ?? '');
    },
  );

  api.put(
    '/api/settings/mine',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'Changes your own overrides. Keys left out keep their value; null clears an override, ' +
          'so the farm value applies again. Farm-only settings are refused, and so is an API ' +
          'token: personal settings change from a signed-in session only. A change of ' +
          '`clearMinS` or `clearMaxS` that leaves your shortest clearing time above your longest, ' +
          'counting the farm values you follow, is refused (`clearing_range_inverted`).',
        body: OverrideChanges,
        response: { 200: SettingsBody, 400: ErrorBody, 403: ErrorBody },
      },
    },
    async (request, reply) => {
      // A token may be narrow (only printers.view), yet personal settings decide what its owner is
      // told and when; changing them stays with the person in a browser session.
      if (request.principal?.via !== 'session') {
        return reply
          .code(403)
          .send(fail('session_required', 'Change your settings from a signed-in session'));
      }
      const refused = problem(request.body, 'user');
      if (refused !== null) return reply.code(400).send(refused);
      const userId = request.principal?.userId ?? '';
      // Only a change of the person's own range is checked: a farm change may have inverted it
      // since, and that is resolved in their effective settings (spec 9.4a).
      if (
        touchesClearingRange(request.body) &&
        clearingRangeInverted(
          await deps.settings.farm(),
          withChanges(await deps.settings.mine(userId), request.body),
        )
      ) {
        return reply.code(400).send(INVERTED);
      }
      await deps.settings.setMine(userId, request.body);
      return answer(userId);
    },
  );
}
