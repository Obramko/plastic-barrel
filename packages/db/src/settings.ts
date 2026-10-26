import { readSettings, type Settings, type UserSettings } from '@plastic-barrel/core';
import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

/** Changes to a person's overrides; `null` clears one, so the farm value applies again. */
export type UserSettingChanges = { [K in keyof UserSettings]?: UserSettings[K] | null };

/**
 * The two storage layers of settings (ADR 0011). Values are validated before they are stored; what
 * is read back is filtered again, so a value that a newer rule rejects falls back to the default.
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

  async user(userId: string): Promise<Partial<UserSettings>> {
    const rows = await this.#db
      .selectFrom('user_settings')
      .select(['key', 'value'])
      .where('user_id', '=', userId)
      .execute();
    return readSettings(Object.fromEntries(rows.map((row) => [row.key, row.value])), 'user');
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
}
