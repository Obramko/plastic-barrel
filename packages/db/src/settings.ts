import {
  FARM_TARGET,
  type KioskOwnSettings,
  NO_OVERRIDES,
  type PrinterOverrides,
  type PrinterSettings,
  readSettings,
  type SettingContext,
  type Settings,
  type SettingValues,
  type UserSettings,
} from '@plastic-barrel/core';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from './database.ts';

/** Changes to a person's overrides; `null` clears one, so the farm value applies again. */
export type UserSettingChanges = {
  [K in keyof (UserSettings & KioskOwnSettings)]?: (UserSettings & KioskOwnSettings)[K] | null;
};
/** Changes to a model's, a profile's or a printer's values; `null` clears one, so it inherits again. */
export type PrinterSettingChanges = { [K in keyof PrinterSettings]?: PrinterSettings[K] | null };
/** A setting value for a level target that does not exist, such as an unknown order. */
export class UnknownSettingTargetError extends Error {}

/** What a setting value can be set for besides the farm and a person. */
export type OverrideLevel =
  | 'location'
  | 'place'
  | 'printer'
  | 'model'
  | 'profile'
  | 'order'
  | 'queue';

const OVERRIDE_LEVELS: readonly OverrideLevel[] = [
  'location',
  'place',
  'printer',
  'model',
  'profile',
  'order',
  'queue',
];

/**
 * The storage layers of settings: the farm and a person (ADR 0011), a location, a place, a printer,
 * a printer model, a printer profile, an order (ADR 0013) and a queue (ADR 0027). Values are
 * validated before they are stored; what is read back is filtered again, so a value that a newer rule rejects falls back to the default.
 */
export class SettingsRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async farm(): Promise<Partial<Settings>> {
    const rows = await this.#db.selectFrom('farm_settings').select(['key', 'value']).execute();
    return readSettings(Object.fromEntries(rows.map((row) => [row.key, row.value])), 'farm');
  }

  /**
   * A user's own values: a person's overrides, or a kiosk's own values (kiosk design, section 12). A
   * kiosk is a user, so both sit in `user_settings`; the routes that write them decide which keys a
   * user may hold.
   */
  async user(userId: string): Promise<Partial<UserSettings & KioskOwnSettings>> {
    const rows = await this.#db
      .selectFrom('user_settings')
      .select(['key', 'value'])
      .where('user_id', '=', userId)
      .execute();
    const stored = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    return { ...readSettings(stored, 'user'), ...readSettings(stored, 'kiosk') };
  }

  async setFarm(changes: Partial<Settings>, now: Date): Promise<void> {
    const values = Object.entries(changes).map(([key, value]) => ({
      key,
      value: JSON.stringify(value),
      updated_at: now,
    }));
    if (values.length === 0) return;
    await this.#db
      .insertInto('farm_settings')
      .values(values)
      .onConflict((oc) =>
        oc.column('key').doUpdateSet((eb) => ({
          value: eb.ref('excluded.value'),
          updated_at: eb.ref('excluded.updated_at'),
        })),
      )
      .execute();
  }

  async setUser(userId: string, changes: UserSettingChanges): Promise<void> {
    const entries = Object.entries(changes);
    const cleared = entries.filter(([, value]) => value === null).map(([key]) => key);
    const set = entries
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([key, value]) => ({ user_id: userId, key, value: JSON.stringify(value) }));
    await this.#db.transaction().execute(async (trx) => {
      if (cleared.length > 0) {
        await trx
          .deleteFrom('user_settings')
          .where('user_id', '=', userId)
          .where('key', 'in', cleared)
          .execute();
      }
      if (set.length > 0) {
        await trx
          .insertInto('user_settings')
          .values(set)
          .onConflict((oc) =>
            oc
              .columns(['user_id', 'key'])
              .doUpdateSet((eb) => ({ value: eb.ref('excluded.value') })),
          )
          .execute();
      }
    });
  }

  /**
   * Every stored value the context reaches, by level and target id, for `resolveSetting`: the farm's
   * under `FARM_TARGET`, and one entry for each level the context names, empty when it holds none.
   */
  async valuesFor(context: SettingContext): Promise<SettingValues> {
    const [values] = await this.valuesForMany([context]);
    return values ?? {};
  }

  /**
   * What `valuesFor` gives for each of `contexts`, in their order, from two queries however many
   * there are: the farm's values and every level the contexts name.
   */
  async valuesForMany(contexts: readonly SettingContext[]): Promise<SettingValues[]> {
    if (contexts.length === 0) return [];
    const wantedOf = (context: SettingContext) =>
      OVERRIDE_LEVELS.flatMap((level) => {
        const target = context[level];
        return target === undefined ? [] : [{ level, target }];
      });
    const wanted = new Map(
      contexts.flatMap(wantedOf).map((one) => [`${one.level}|${one.target}`, one]),
    );
    const farm = await this.farm();
    const rows =
      wanted.size === 0
        ? []
        : await this.#db
            .selectFrom('setting_values')
            .select(['level', 'target_id', 'key', 'value'])
            .where((eb) =>
              eb.or(
                [...wanted.values()].map(({ level, target }) =>
                  eb.and([eb('level', '=', level), eb('target_id', '=', target)]),
                ),
              ),
            )
            .execute();
    const stored = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      const key = `${row.level}|${row.target_id}`;
      stored.set(key, { ...stored.get(key), [row.key]: row.value });
    }
    return contexts.map((context) => {
      const values: SettingValues = { farm: { [FARM_TARGET]: { ...farm } } };
      for (const { level, target } of wantedOf(context)) {
        values[level] = { [target]: readSettings(stored.get(`${level}|${target}`) ?? {}, level) };
      }
      return values;
    });
  }

  /** A model's, a profile's or a printer's own values, filtered like every other layer. */
  async overrides(level: OverrideLevel, targetId: string): Promise<Partial<PrinterSettings>> {
    const rows = await this.#db
      .selectFrom('setting_values')
      .select(['key', 'value'])
      .where('level', '=', level)
      .where('target_id', '=', targetId)
      .execute();
    return readSettings(Object.fromEntries(rows.map((row) => [row.key, row.value])), level);
  }

  /**
   * The overrides of each printer, its profile, its model and, for a printer that names it, its
   * location, by printer id, in one query.
   */
  async printerOverrides(
    printers: ReadonlyArray<{
      id: string;
      modelId: string | null;
      profileId: string | null;
      location?: { id: string };
    }>,
  ): Promise<Map<string, PrinterOverrides>> {
    const result = new Map(printers.map((printer) => [printer.id, NO_OVERRIDES]));
    if (printers.length === 0) return result;
    const printerIds = printers.map((printer) => printer.id);
    const modelIds = [
      ...new Set(
        printers.flatMap((printer) => (printer.modelId === null ? [] : [printer.modelId])),
      ),
    ];
    const profileIds = [
      ...new Set(
        printers.flatMap((printer) => (printer.profileId === null ? [] : [printer.profileId])),
      ),
    ];
    const locationIds = [
      ...new Set(
        printers.flatMap((printer) =>
          printer.location === undefined ? [] : [printer.location.id],
        ),
      ),
    ];
    const rows = await this.#db
      .selectFrom('setting_values')
      .select(['level', 'target_id', 'key', 'value'])
      .where((eb) =>
        eb.or([
          eb.and([eb('level', '=', 'printer'), eb('target_id', 'in', printerIds)]),
          ...(modelIds.length === 0
            ? []
            : [eb.and([eb('level', '=', 'model'), eb('target_id', 'in', modelIds)])]),
          ...(profileIds.length === 0
            ? []
            : [eb.and([eb('level', '=', 'profile'), eb('target_id', 'in', profileIds)])]),
          ...(locationIds.length === 0
            ? []
            : [eb.and([eb('level', '=', 'location'), eb('target_id', 'in', locationIds)])]),
        ]),
      )
      .execute();
    const stored = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      const id = `${row.level}:${row.target_id}`;
      stored.set(id, { ...stored.get(id), [row.key]: row.value });
    }
    const layer = (level: OverrideLevel, id: string | null) =>
      id === null ? {} : readSettings(stored.get(`${level}:${id}`) ?? {}, level);
    for (const printer of printers) {
      result.set(printer.id, {
        model: layer('model', printer.modelId),
        profile: layer('profile', printer.profileId),
        printer: layer('printer', printer.id),
        ...(printer.location === undefined
          ? {}
          : { location: layer('location', printer.location.id) }),
      });
    }
    return result;
  }

  async setOverrides(
    level: OverrideLevel,
    targetId: string,
    changes: PrinterSettingChanges,
    now: Date,
  ): Promise<void> {
    await this.#db
      .transaction()
      .execute((trx) => writeOverrides(trx, level, targetId, changes, now));
  }
}

/** Writes a level's own values in a transaction the caller holds; see `setOverrides`. */
export async function writeOverrides(
  trx: Transaction<Database>,
  level: OverrideLevel,
  targetId: string,
  changes: Readonly<Record<string, unknown>>,
  now: Date,
): Promise<void> {
  const entries = Object.entries(changes);
  const cleared = entries.filter(([, value]) => value === null).map(([key]) => key);
  const set = entries
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => ({
      level,
      target_id: targetId,
      key,
      value: JSON.stringify(value),
      updated_at: now,
    }));
  if (level === 'order') {
    const order = await trx
      .selectFrom('orders')
      .select('id')
      .where('id', '=', targetId)
      .forShare()
      .executeTakeFirst();
    if (order === undefined) throw new UnknownSettingTargetError('No such order');
  }
  if (cleared.length > 0) {
    await trx
      .deleteFrom('setting_values')
      .where('level', '=', level)
      .where('target_id', '=', targetId)
      .where('key', 'in', cleared)
      .execute();
  }
  if (set.length > 0) {
    await trx
      .insertInto('setting_values')
      .values(set)
      .onConflict((oc) =>
        oc.columns(['level', 'target_id', 'key']).doUpdateSet((eb) => ({
          value: eb.ref('excluded.value'),
          updated_at: eb.ref('excluded.updated_at'),
        })),
      )
      .execute();
  }
}

/**
 * Stores a level's values in a transaction the caller holds, but only the ones the level has no
 * value for yet: a value already there is never replaced, whoever wrote it. `null` and `undefined`
 * are skipped. Says whether it wrote a value.
 */
export async function fillOverrides(
  trx: Transaction<Database>,
  level: OverrideLevel,
  targetId: string,
  values: Readonly<Record<string, unknown>>,
  now: Date,
): Promise<boolean> {
  const rows = Object.entries(values)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => ({
      level,
      target_id: targetId,
      key,
      value: JSON.stringify(value),
      updated_at: now,
    }));
  if (rows.length === 0) return false;
  const written = await trx
    .insertInto('setting_values')
    .values(rows)
    .onConflict((oc) => oc.columns(['level', 'target_id', 'key']).doNothing())
    .returning('key')
    .execute();
  return written.length > 0;
}
