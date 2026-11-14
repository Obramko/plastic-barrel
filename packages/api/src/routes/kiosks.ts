import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  effectiveSettings,
  isValidSetting,
  KIOSK_OWN_SETTING_KEYS,
  KIOSK_SETTING_KEYS,
  type KioskOwnSettingKey,
  type KioskSettingKey,
  type Settings,
} from '@plastic-barrel/core';
import { type AccountRepository, type KioskRepository, KioskRuleError } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type from 'typebox';
import type { AccountChanges } from '../account-changes.ts';
import { fail } from '../errors.ts';
import { DateTime, ErrorBody, IdParams, RoleNames } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';
import { settingChangeSchema, settingDescription, settingValueSchema } from './settings.ts';

const config = { permission: 'kiosks.manage' as const };
const tags = ['kiosks'];

const KioskName = Type.String({
  minLength: 1,
  maxLength: 60,
  description: 'Such as “Farm screen”.',
});
const ScreenName = Type.String({
  minLength: 1,
  maxLength: 60,
  description: 'Such as “By the rack”.',
});
const KioskKind = Type.Union([Type.Literal('touch'), Type.Literal('board')], {
  description:
    '`touch` for a touch screen with buttons, `board` for a display board with nothing to press.',
});
const Ids = Type.Array(Type.String({ format: 'uuid' }), { maxItems: 500 });
const KioskShows = Type.Union(
  [Type.Object({ locations: Ids, places: Ids, printers: Ids }), Type.Null()],
  {
    description:
      'What the kiosk shows (kiosk design, section 13a): whole locations, places and single printers. Null shows every printer; empty lists show none.',
  },
);
const KioskScreen = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  connectedBy: Type.String({ description: 'The username of whoever connected the screen.' }),
  connectedAt: DateTime,
  lastSeenAt: Type.Union([DateTime, Type.Null()], {
    description: 'The screen’s last request, written at most once a minute.',
  }),
});
export const Kiosk = Type.Object({
  id: Type.String({ format: 'uuid', description: 'The kiosk’s user id.' }),
  name: Type.String(),
  kind: KioskKind,
  roles: Type.Array(Type.String()),
  shows: KioskShows,
  screens: Type.Array(KioskScreen),
  createdAt: DateTime,
});
const ScreenParams = Type.Object({
  id: Type.String({ format: 'uuid' }),
  screenId: Type.String({ format: 'uuid' }),
});

function valuesOf<K extends KioskOwnSettingKey>(keys: readonly K[], partial: boolean) {
  const entries = Object.fromEntries(
    keys.map((key) => {
      const schema = settingValueSchema(key, settingDescription(key));
      return [key, partial ? Type.Optional(schema) : schema];
    }),
  );
  return Type.Object(entries);
}
const KioskOwnChanges = Type.Object(
  Object.fromEntries(KIOSK_OWN_SETTING_KEYS.map((key) => [key, settingChangeSchema(key)])),
);
const KioskFarmChanges = Type.Object(
  Object.fromEntries(KIOSK_SETTING_KEYS.map((key) => [key, settingChangeSchema(key)])),
);
const KioskFarmValues = valuesOf(KIOSK_SETTING_KEYS, false);
const KioskSettings = Type.Object({
  own: valuesOf(KIOSK_OWN_SETTING_KEYS, true),
  effective: valuesOf(KIOSK_OWN_SETTING_KEYS, false),
});

function refuse(reply: FastifyReply, error: KioskRuleError) {
  return reply.code(400).send(fail(error.code, error.message));
}

/** Why a settings body cannot be stored, or null; `allowed` lists the keys it may hold. */
function settingsProblem(
  body: Record<string, unknown>,
  allowed: readonly string[],
  clearable: boolean,
): string | null {
  for (const [key, value] of Object.entries(body)) {
    if (!allowed.includes(key)) return `${key} is not a kiosk setting`;
    if (value === null && clearable) continue;
    if (!isValidSetting(key as KioskOwnSettingKey, value)) return `Invalid value for ${key}`;
  }
  return null;
}

function pick<K extends keyof Settings>(settings: Partial<Settings>, keys: readonly K[]) {
  const result: Partial<Pick<Settings, K>> = {};
  for (const key of keys) {
    if (settings[key] !== undefined) result[key] = settings[key];
  }
  return result;
}

/**
 * Kiosks, the shared screens at the farm, and their screens (kiosk design, sections 1, 12 and 13),
 * for whoever holds `kiosks.manage`. A kiosk never holds an `is_admin` role.
 */
export function kioskRoutes(
  app: FastifyInstance,
  deps: {
    kiosks: KioskRepository;
    accounts: AccountRepository;
    settings: SettingsService;
    accountChanges: AccountChanges;
    now: () => Date;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  async function kioskSettings(id: string) {
    const own = await deps.settings.mine(id);
    const effective = effectiveSettings(await deps.settings.farm(), own);
    return {
      own: pick(own, KIOSK_OWN_SETTING_KEYS),
      effective: pick(effective, KIOSK_OWN_SETTING_KEYS),
    };
  }

  api.get(
    '/api/kiosks',
    {
      config,
      schema: {
        tags,
        description: 'Every kiosk with its roles, what it shows and its connected screens.',
        response: { 200: Type.Array(Kiosk) },
      },
    },
    async () => deps.kiosks.list(),
  );

  api.get(
    '/api/kiosks/count',
    {
      config: { permission: 'users.manage' },
      schema: {
        tags,
        description:
          'How many kiosks there are, for the line on the Access page that points to the Kiosks tab.',
        response: { 200: Type.Object({ count: Type.Integer() }) },
      },
    },
    async () => ({ count: (await deps.kiosks.list()).length }),
  );

  api.post(
    '/api/kiosks',
    {
      config,
      schema: {
        tags,
        description:
          'Makes a kiosk. `roles` defaults to the built-in `kiosk` role while it exists. A display board starts with its own display style set to small cards. 400 `kiosk_name_taken`, `unknown_roles`, `shows_not_found`, and `admin_role_protected` for any role with the admin flag: a kiosk never holds one.',
        body: Type.Object({
          name: KioskName,
          kind: KioskKind,
          roles: Type.Optional(RoleNames),
          shows: Type.Optional(KioskShows),
        }),
        response: { 201: Kiosk, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const { kind, shows } = request.body;
      const roles =
        request.body.roles ??
        ((await deps.accounts.listRoles()).some((role) => role.name === 'kiosk') ? ['kiosk'] : []);
      try {
        const kiosk = await deps.kiosks.create(
          { name: request.body.name.trim(), kind, roles, shows: shows ?? null },
          deps.now(),
        );
        if (kind === 'board') await deps.settings.setMine(kiosk.id, { kioskDisplayStyle: 'small' });
        deps.accountChanges.emit();
        return reply.code(201).send(kiosk);
      } catch (error) {
        if (error instanceof KioskRuleError) return refuse(reply, error);
        throw error;
      }
    },
  );

  api.patch(
    '/api/kiosks/:id',
    {
      config,
      schema: {
        tags,
        description:
          'Changes a kiosk. Fields left out keep their value. The same refusals as making one, and 404 `kiosk_not_found`. Its screens follow the change at once.',
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(KioskName),
          kind: Type.Optional(KioskKind),
          roles: Type.Optional(RoleNames),
          shows: Type.Optional(KioskShows),
        }),
        response: { 200: Kiosk, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { name, ...rest } = request.body;
      try {
        const kiosk = await deps.kiosks.update(request.params.id, {
          ...rest,
          ...(name === undefined ? {} : { name: name.trim() }),
        });
        if (kiosk === null) return reply.code(404).send(fail('kiosk_not_found', 'No such kiosk'));
        deps.accountChanges.emit();
        return kiosk;
      } catch (error) {
        if (error instanceof KioskRuleError) return refuse(reply, error);
        throw error;
      }
    },
  );

  api.delete(
    '/api/kiosks/:id',
    {
      config,
      schema: {
        tags,
        description: 'Deletes a kiosk with its screens, which are signed out at once.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!(await deps.kiosks.delete(request.params.id))) {
        return reply.code(404).send(fail('kiosk_not_found', 'No such kiosk'));
      }
      deps.accountChanges.emit();
      return reply.code(204).send(null);
    },
  );

  api.get(
    '/api/kiosks/:id/settings',
    {
      config,
      schema: {
        tags,
        description:
          'A kiosk’s own settings (`own`) and what applies to it (`effective`): the kiosk settings, language, time zone and animations.',
        params: IdParams,
        response: { 200: KioskSettings, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.kiosks.findByUser(request.params.id)) === null) {
        return reply.code(404).send(fail('kiosk_not_found', 'No such kiosk'));
      }
      return kioskSettings(request.params.id);
    },
  );

  api.put(
    '/api/kiosks/:id/settings',
    {
      config,
      schema: {
        tags,
        description:
          'Changes a kiosk’s own settings. Keys left out keep their value; null clears one, so the farm’s applies. Only the kiosk settings, `language`, `timeZone` and `animations`; any other key is refused (`invalid_setting`).',
        params: IdParams,
        body: KioskOwnChanges,
        response: { 200: KioskSettings, 400: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.kiosks.findByUser(request.params.id)) === null) {
        return reply.code(404).send(fail('kiosk_not_found', 'No such kiosk'));
      }
      const body = request.body as Record<string, unknown>;
      const problem = settingsProblem(body, KIOSK_OWN_SETTING_KEYS, true);
      if (problem !== null) return reply.code(400).send(fail('invalid_setting', problem));
      await deps.settings.setMine(request.params.id, body);
      return kioskSettings(request.params.id);
    },
  );

  api.put(
    '/api/kiosks/settings',
    {
      config,
      schema: {
        tags,
        description:
          'Changes the farm’s kiosk values, which every kiosk follows unless it has its own. Only the kiosk settings (`invalid_setting` otherwise); a farm value cannot be cleared. `settings.manage` changes them on `PUT /api/settings/farm` as well.',
        body: KioskFarmChanges,
        response: { 200: KioskFarmValues, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const body = request.body as Record<string, unknown>;
      const problem = settingsProblem(body, KIOSK_SETTING_KEYS, false);
      if (problem !== null) return reply.code(400).send(fail('invalid_setting', problem));
      await deps.settings.setFarm(body as Partial<Pick<Settings, KioskSettingKey>>);
      return pick(effectiveSettings(await deps.settings.farm(), {}), KIOSK_SETTING_KEYS);
    },
  );

  api.patch(
    '/api/kiosks/:id/screens/:screenId',
    {
      config,
      schema: {
        tags,
        description: 'Renames a screen. 404 `screen_not_found`.',
        params: ScreenParams,
        body: Type.Object({ name: ScreenName }),
        response: { 200: Kiosk, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id, screenId } = request.params;
      if (!(await deps.kiosks.renameScreen(id, screenId, request.body.name.trim()))) {
        return reply.code(404).send(fail('screen_not_found', 'No such screen'));
      }
      return (
        (await deps.kiosks.get(id)) ??
        reply.code(404).send(fail('kiosk_not_found', 'No such kiosk'))
      );
    },
  );

  api.delete(
    '/api/kiosks/:id/screens/:screenId',
    {
      config,
      schema: {
        tags,
        description:
          'Disconnects a screen: its session ends, its event stream closes and it shows the connect screen. 404 `screen_not_found`.',
        params: ScreenParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id, screenId } = request.params;
      if ((await deps.kiosks.deleteScreen(id, screenId)) === null) {
        return reply.code(404).send(fail('screen_not_found', 'No such screen'));
      }
      deps.accountChanges.emit();
      return reply.code(204).send(null);
    },
  );
}
