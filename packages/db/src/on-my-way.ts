import type { OnMyWay, OnMyWayEnd } from '@plastic-barrel/core';
import type { Kysely, Selectable } from 'kysely';
import type { Database, OnMyWayTable } from './database.ts';

/** Answers of "I'm going" (spec 4.8.6a): the open one and the history of ended ones. */
export class OnMyWayRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** The one not ended yet, even when its time has run out; null without one. */
  async open(): Promise<OnMyWay | null> {
    const row = await this.#db
      .selectFrom('on_my_way')
      .selectAll()
      .where('ended_at', 'is', null)
      .executeTakeFirst();
    return row === undefined ? null : toOnMyWay(row);
  }

  /** When the last one ended that reminded everyone again; null for none. */
  async lastMissedAt(): Promise<Date | null> {
    const row = await this.#db
      .selectFrom('on_my_way')
      .select((eb) => eb.fn.max('ended_at').as('at'))
      .where('reminds_again', '=', true)
      .executeTakeFirst();
    return row?.at ?? null;
  }

  /** Opens one; fails while another one is open. */
  async start(way: Omit<OnMyWay, 'id'>): Promise<OnMyWay> {
    const row = await this.#db
      .insertInto('on_my_way')
      .values({ user_id: way.userId, username: way.username, since: way.since, until: way.until })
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
    userId: row.user_id,
    username: row.username,
    since: row.since,
    until: row.until,
  };
}
