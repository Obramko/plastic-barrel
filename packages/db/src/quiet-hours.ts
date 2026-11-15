import type { QuietHours, QuietWindow } from '@plastic-barrel/core';
import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

const NONE: QuietHours = { weekly: [], until: null, dangerRings: true };

/** People's quiet hours (spec 4.8.3a); a person without a row has none. */
export class QuietHoursRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** A person's quiet hours; none when they set none. */
  async get(userId: string): Promise<QuietHours> {
    return (await this.forUsers([userId])).get(userId) ?? { ...NONE };
  }

  /** The quiet hours of each of these people, by user id; every id is in the map. */
  async forUsers(userIds: readonly string[]): Promise<Map<string, QuietHours>> {
    const found = new Map<string, QuietHours>(userIds.map((id) => [id, { ...NONE }]));
    if (userIds.length === 0) return found;
    const rows = await this.#db
      .selectFrom('quiet_hours')
      .select(['user_id', 'weekly', 'until', 'danger_rings'])
      .where('user_id', 'in', [...userIds])
      .execute();
    for (const row of rows) {
      found.set(row.user_id, {
        weekly: (row.weekly ?? []) as QuietWindow[],
        until: row.until,
        dangerRings: row.danger_rings,
      });
    }
    return found;
  }

  /** Sets the week of windows and the danger switch; the one-off stretch stays. */
  async setWeek(
    userId: string,
    weekly: QuietWindow[],
    dangerRings: boolean,
    now: Date,
  ): Promise<void> {
    const values = { weekly: JSON.stringify(weekly), danger_rings: dangerRings, updated_at: now };
    await this.#db
      .insertInto('quiet_hours')
      .values({ user_id: userId, ...values })
      .onConflict((oc) => oc.column('user_id').doUpdateSet(values))
      .execute();
  }

  /** Sets or ends (null) the one-off "do not disturb" stretch; the week stays. */
  async setUntil(userId: string, until: Date | null, now: Date): Promise<void> {
    await this.#db
      .insertInto('quiet_hours')
      .values({ user_id: userId, until, updated_at: now })
      .onConflict((oc) => oc.column('user_id').doUpdateSet({ until, updated_at: now }))
      .execute();
  }
}
