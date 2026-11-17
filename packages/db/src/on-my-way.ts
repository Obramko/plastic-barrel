import type { OnMyWay, OnMyWayEnd } from '@plastic-barrel/core';
import type { Kysely, Selectable } from 'kysely';
import type { Database, OnMyWayTable } from './database.ts';

/** Answers of "I'm going" (spec 4.8.6a): the open ones, one per location, and the ended ones. */
export class OnMyWayRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** The ones not ended yet, even when their time has run out; at most one per location. */
  async open(): Promise<OnMyWay[]> {
    const rows = await this.#db
      .selectFrom('on_my_way')
      .selectAll()
      .where('ended_at', 'is', null)
      .orderBy('since')
      .execute();
    return rows.map(toOnMyWay);
  }

  /** When the last one that reminded everyone again ended, by location id; none for none. */
  async lastMissedAt(): Promise<Map<string, Date>> {
    const rows = await this.#db
      .selectFrom('on_my_way')
      .select(['location_id', (eb) => eb.fn.max('ended_at').as('at')])
      .where('reminds_again', '=', true)
      .groupBy('location_id')
      .execute();
    return new Map(rows.flatMap((row) => (row.at === null ? [] : [[row.location_id, row.at]])));
  }

  /** Opens one; fails while another one is open at the same location. */
  async start(way: Omit<OnMyWay, 'id'>): Promise<OnMyWay> {
    const row = await this.#db
      .insertInto('on_my_way')
      .values({
        location_id: way.locationId,
        user_id: way.userId,
        username: way.username,
        since: way.since,
        until: way.until,
        via: way.via,
        set_by_id: way.setBy?.userId ?? null,
        set_by_name: way.setBy?.username ?? null,
        kind: way.kind ?? 'going',
        call_at: way.callAt ?? null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toOnMyWay(row);
  }

  /** Closes it; one already closed stays as it was. */
  async end(
    id: string,
    ended: { endedAt: Date; reason: OnMyWayEnd; remindsAgain: boolean },
  ): Promise<void> {
    await this.#db
      .updateTable('on_my_way')
      .set({
        ended_at: ended.endedAt,
        end_reason: ended.reason,
        reminds_again: ended.remindsAgain,
      })
      .where('id', '=', id)
      .where('ended_at', 'is', null)
      .execute();
  }
}

function toOnMyWay(row: Selectable<OnMyWayTable>): OnMyWay {
  return {
    id: row.id,
    locationId: row.location_id,
    userId: row.user_id,
    username: row.username,
    since: row.since,
    until: row.until,
    via: row.via,
    setBy: row.set_by_name === null ? null : { userId: row.set_by_id, username: row.set_by_name },
    kind: row.kind === 'postponed' ? 'postponed' : 'going',
    callAt: row.call_at,
  };
}
