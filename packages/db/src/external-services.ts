import type { Kysely, Selectable } from 'kysely';
import type { Database, ExternalServicesTable } from './database.ts';

export type ExternalServiceType = 'spoolman';

/** A service outside the farm that the server calls, such as the farm's Spoolman. */
export interface ExternalService {
  id: string;
  type: ExternalServiceType;
  name: string;
  url: string;
  /** The HTTP Basic login; null for none. The password is a farm secret. */
  username: string | null;
}

export interface NewExternalService {
  type: ExternalServiceType;
  name: string;
  url: string;
  username?: string | null;
}

/** A second service where the farm keeps one, such as a second Spoolman. */
export class ExternalServiceError extends Error {
  readonly code = 'spoolman_exists';
}

function toService(row: Selectable<ExternalServicesTable>): ExternalService {
  return { id: row.id, type: row.type, name: row.name, url: row.url, username: row.username };
}

/** The farm's external services (M2a plan R2): at most one Spoolman. */
export class ExternalServiceRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(): Promise<ExternalService[]> {
    const rows = await this.#db
      .selectFrom('external_services')
      .selectAll()
      .orderBy('type')
      .orderBy('name')
      .execute();
    return rows.map(toService);
  }

  async get(id: string): Promise<ExternalService | null> {
    const row = await this.#db
      .selectFrom('external_services')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toService(row);
  }

  /** The farm's Spoolman, or null while it has none. */
  async spoolman(): Promise<ExternalService | null> {
    const row = await this.#db
      .selectFrom('external_services')
      .selectAll()
      .where('type', '=', 'spoolman')
      .executeTakeFirst();
    return row === undefined ? null : toService(row);
  }

  /** Adds a service; a second Spoolman is refused with an `ExternalServiceError`. */
  async create(input: NewExternalService): Promise<ExternalService> {
    try {
      const row = await this.#db
        .insertInto('external_services')
        .values({ ...input, username: input.username ?? null })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toService(row);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'constraint' in error &&
        error.constraint === 'external_services_one_spoolman'
      ) {
        throw new ExternalServiceError('The farm already has a Spoolman');
      }
      throw error;
    }
  }

  /** Changes a service's name, address or login; null when there is none. */
  async update(
    id: string,
    changes: Partial<{ name: string; url: string; username: string | null }>,
  ): Promise<ExternalService | null> {
    if (Object.values(changes).every((value) => value === undefined)) return this.get(id);
    const row = await this.#db
      .updateTable('external_services')
      .set(changes)
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row === undefined ? null : toService(row);
  }

  /** Deletes a service; false when there was none. */
  async delete(id: string): Promise<boolean> {
    const result = await this.#db
      .deleteFrom('external_services')
      .where('id', '=', id)
      .executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
