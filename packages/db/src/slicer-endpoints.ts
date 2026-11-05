import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { Database, SlicerEndpointsTable } from './database.ts';

/** A slicer endpoint of a printer profile (M2b spec 2.6); its key is never part of it. */
export interface SlicerEndpoint {
  id: string;
  printerProfileId: string;
  /** The part of the address after `/slicer/`. */
  segment: string;
  createdAt: Date;
  replacedAt: Date | null;
  lastFileAt: Date | null;
}

/** A printer profile has an endpoint already. */
export class SlicerEndpointExistsError extends Error {
  constructor() {
    super('The printer profile has a slicer endpoint already');
  }
}

const hash = (key: string) => createHash('sha256').update(key).digest('hex');
/** 32 random bytes in base64url: the key a slicer sends in `X-Api-Key`. */
const newKey = () => randomBytes(32).toString('base64url');

function toEndpoint(row: Selectable<SlicerEndpointsTable>): SlicerEndpoint {
  return {
    id: row.id,
    printerProfileId: row.printer_profile_id,
    segment: row.segment,
    createdAt: row.created_at,
    replacedAt: row.replaced_at,
    lastFileAt: row.last_file_at,
  };
}

/**
 * The slicer endpoints (M2b spec 2.6). A key is made of 32 random bytes, shown once when it is made
 * and kept only as its SHA-256.
 */
export class SlicerEndpointRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Makes the endpoint of a printer profile; one that has one throws `SlicerEndpointExistsError`. */
  async create(printerProfileId: string): Promise<{ endpoint: SlicerEndpoint; key: string }> {
    const key = newKey();
    try {
      const row = await this.#db
        .insertInto('slicer_endpoints')
        .values({
          printer_profile_id: printerProfileId,
          segment: randomBytes(12).toString('base64url'),
          key_hash: hash(key),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return { endpoint: toEndpoint(row), key };
    } catch (error) {
      if (
        (error as { constraint?: string }).constraint === 'slicer_endpoints_printer_profile_id_key'
      ) {
        throw new SlicerEndpointExistsError();
      }
      throw error;
    }
  }

  /** Gives the endpoint a new key, so the old one fails from now; null for an unknown endpoint. */
  async replaceKey(
    id: string,
    at: Date,
  ): Promise<{ endpoint: SlicerEndpoint; key: string } | null> {
    const key = newKey();
    const row = await this.#db
      .updateTable('slicer_endpoints')
      .set({ key_hash: hash(key), replaced_at: at })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    return row === undefined ? null : { endpoint: toEndpoint(row), key };
  }

  async list(): Promise<SlicerEndpoint[]> {
    const rows = await this.#db
      .selectFrom('slicer_endpoints')
      .selectAll()
      .orderBy('created_at')
      .execute();
    return rows.map(toEndpoint);
  }

  async get(id: string): Promise<SlicerEndpoint | null> {
    const row = await this.#db
      .selectFrom('slicer_endpoints')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toEndpoint(row);
  }

  async byProfile(printerProfileId: string): Promise<SlicerEndpoint | null> {
    const row = await this.#db
      .selectFrom('slicer_endpoints')
      .selectAll()
      .where('printer_profile_id', '=', printerProfileId)
      .executeTakeFirst();
    return row === undefined ? null : toEndpoint(row);
  }

  /** The endpoint at this address whose key this is; null for a wrong key or address. */
  async verify(segment: string, key: string): Promise<SlicerEndpoint | null> {
    const row = await this.#db
      .selectFrom('slicer_endpoints')
      .selectAll()
      .where('segment', '=', segment)
      .executeTakeFirst();
    if (row === undefined) return null;
    const given = Buffer.from(hash(key), 'hex');
    const stored = Buffer.from(row.key_hash, 'hex');
    return given.length === stored.length && timingSafeEqual(given, stored)
      ? toEndpoint(row)
      : null;
  }

  /** Records that a file came through the endpoint. */
  async touch(id: string, at: Date): Promise<void> {
    await this.#db
      .updateTable('slicer_endpoints')
      .set({ last_file_at: at })
      .where('id', '=', id)
      .execute();
  }

  /** Deletes an endpoint; false when there was none. */
  async delete(id: string): Promise<boolean> {
    const result = await this.#db
      .deleteFrom('slicer_endpoints')
      .where('id', '=', id)
      .executeTakeFirst();
    return Number(result.numDeletedRows) > 0;
  }
}
