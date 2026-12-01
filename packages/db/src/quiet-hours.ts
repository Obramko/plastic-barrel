import {
  NO_REPORTS,
  type QuietHours,
  type QuietModes,
  type QuietWindow,
  quietModesOf,
  type ReportChannels,
} from '@plastic-barrel/core';
import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

/** A person's quiet hours with what each shelf does in them and where the reports go. */
export interface StoredQuietHours extends QuietHours {
  modes: QuietModes;
  reports: ReportChannels;
}

function none(): StoredQuietHours {
  return {
    weekly: [],
    until: null,
    dangerRings: true,
    modes: quietModesOf({}),
    reports: { evening: [], morning: [] },
  };
}

function reportsOf(stored: unknown): ReportChannels {
  const own = (stored ?? {}) as Partial<ReportChannels>;
  return {
    evening: Array.isArray(own.evening) ? [...own.evening] : [...NO_REPORTS.evening],
    morning: Array.isArray(own.morning) ? [...own.morning] : [...NO_REPORTS.morning],
  };
}

/** People's quiet hours (spec 4.8.3a, release spec 5.5); a person without a row has none. */
export class QuietHoursRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** A person's quiet hours; none when they set none. */
  async get(userId: string): Promise<StoredQuietHours> {
    return (await this.forUsers([userId])).get(userId) ?? none();
  }

  /** The quiet hours of each of these people, by user id; every id is in the map. */
  async forUsers(userIds: readonly string[]): Promise<Map<string, StoredQuietHours>> {
    const found = new Map<string, StoredQuietHours>(userIds.map((id) => [id, none()]));
    if (userIds.length === 0) return found;
    const rows = await this.#db
      .selectFrom('quiet_hours')
      .select(['user_id', 'weekly', 'until', 'danger_rings', 'modes', 'reports'])
      .where('user_id', 'in', [...userIds])
      .execute();
    for (const row of rows) {
      found.set(row.user_id, {
        weekly: (row.weekly ?? []) as QuietWindow[],
        until: row.until,
        dangerRings: row.danger_rings,
        modes: quietModesOf(row.modes),
        reports: reportsOf(row.reports),
      });
    }
    return found;
  }

  /**
   * Sets the week of windows and the danger switch, and the modes and reports when given; the
   * one-off stretch stays.
   */
  async setWeek(
    userId: string,
    weekly: QuietWindow[],
    dangerRings: boolean,
    now: Date,
    extra: { modes?: QuietModes; reports?: ReportChannels } = {},
  ): Promise<void> {
    const values = {
      weekly: JSON.stringify(weekly),
      danger_rings: dangerRings,
      ...(extra.modes === undefined ? {} : { modes: JSON.stringify(extra.modes) }),
      ...(extra.reports === undefined ? {} : { reports: JSON.stringify(extra.reports) }),
      updated_at: now,
    };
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

  /**
   * Takes the report of `kind` due at `dueAt` for a chat. Answers false when it was taken already,
   * so a report goes out once however often a channel asks.
   */
  async claimReport(
    report: { channel: string; address: string; kind: string; dueAt: Date },
    now: Date,
  ): Promise<boolean> {
    const taken = await this.#db
      .insertInto('chat_reports')
      .values({
        channel: report.channel,
        address: report.address,
        kind: report.kind,
        due_at: report.dueAt,
        sent_at: now,
      })
      .onConflict((oc) => oc.doNothing())
      .returning('kind')
      .executeTakeFirst();
    return taken !== undefined;
  }
}
