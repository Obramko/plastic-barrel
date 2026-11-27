import { type Kysely, type Selectable, sql } from 'kysely';
import type { Database, OutsideSchedulersTable } from './database.ts';

/** A scheduler that runs outside the server and registered through the API (spec 11.6h). */
export interface OutsideScheduler {
  id: string;
  name: string;
  /** The API token that answers for it; null once that token is revoked. */
  tokenId: string | null;
  /** Whether it answers imagined situations (spec 11.6i). */
  imagines: boolean;
  registeredAt: Date;
  /** When it last read a request or answered; null before the first time. */
  lastSeenAt: Date | null;
}

/** The id is bound to another token that still exists. */
export class OutsideSchedulerTaken extends Error {
  readonly code = 'scheduler_taken';
}

function toScheduler(row: Selectable<OutsideSchedulersTable>): OutsideScheduler {
  return {
    id: row.id,
    name: row.name,
    tokenId: row.token_id,
    imagines: row.imagines,
    registeredAt: row.registered_at,
    lastSeenAt: row.last_seen_at,
  };
}

/** The registrations of outside schedulers. */
export class OutsideSchedulerRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * Registers a scheduler, or registers it again with a new name or capability. The id stays with
   * the token that registered it; another token takes it over only once that token is revoked.
   */
  async register(
    input: { id: string; name: string; tokenId: string; imagines: boolean },
    at: Date,
  ): Promise<OutsideScheduler> {
    const row = await this.#db
      .insertInto('outside_schedulers')
      .values({
        id: input.id,
        name: input.name,
        token_id: input.tokenId,
        imagines: input.imagines,
        registered_at: at,
      })
      .onConflict((conflict) =>
        conflict
          .column('id')
          .doUpdateSet({
            name: input.name,
            token_id: input.tokenId,
            imagines: input.imagines,
            registered_at: at,
          })
          .where(
            sql<boolean>`outside_schedulers.token_id is null or outside_schedulers.token_id = ${input.tokenId}`,
          ),
      )
      .returningAll()
      .executeTakeFirst();
    if (row === undefined) {
      throw new OutsideSchedulerTaken(`Another token answers for ${input.id}`);
    }
    return toScheduler(row);
  }

  async get(id: string): Promise<OutsideScheduler | null> {
    const row = await this.#db
      .selectFrom('outside_schedulers')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toScheduler(row);
  }

  /** Every registration, by name. */
  async list(): Promise<OutsideScheduler[]> {
    const rows = await this.#db
      .selectFrom('outside_schedulers')
      .selectAll()
      .orderBy('name')
      .orderBy('id')
      .execute();
    return rows.map(toScheduler);
  }

  /** Notes that the scheduler read a request or answered. */
  async seen(id: string, at: Date): Promise<void> {
    await this.#db
      .updateTable('outside_schedulers')
      .set({ last_seen_at: at })
      .where('id', '=', id)
      .execute();
  }

  /** Removes a registration; false when there was none. */
  async remove(id: string): Promise<boolean> {
    const done = await this.#db
      .deleteFrom('outside_schedulers')
      .where('id', '=', id)
      .executeTakeFirst();
    return done.numDeletedRows > 0n;
  }
}
