import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Kysely, Selectable } from 'kysely';
import type { Database, SlicerEndpointsTable } from './database.ts';

/**
 * A slicer address of one person for one printer profile (personal slicer addresses design); its key
 * is never part of it.
 */
export interface SlicerEndpoint {
  id: string;
  printerProfileId: string;
  /** The person it belongs to, the sender of every file that comes through it. */
  userId: string;
  /** The part of the address after `/slicer/`. */
  segment: string;
  createdAt: Date;
  replacedAt: Date | null;
  lastFileAt: Date | null;
}

/** The person has an address for the printer profile already. */
export class SlicerEndpointExistsError extends Error {
  constructor() {
    super('You have a slicer address for this printer profile already');
  }
}

const hash = (key: string) => createHash('sha256').update(key).digest('hex');
/** 32 random bytes in base64url: the key a slicer sends in `X-Api-Key`. */
const newKey = () => randomBytes(32).toString('base64url');

function toEndpoint(row: Selectable<SlicerEndpointsTable>): SlicerEndpoint {
  return {
    id: row.id,
    printerProfileId: row.printer_profile_id,
    userId: row.user_id,
    segment: row.segment,
    createdAt: row.created_at,
    replacedAt: row.replaced_at,
    lastFileAt: row.last_file_at,
  };
}

/**
 * The slicer addresses, each of one person for one printer profile. A key is made of 32 random bytes,
 * shown once when it is made and kept only as its SHA-256. Changes go only to the owner's own address.
 */
export class SlicerEndpointRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * Makes a person's address for a printer profile; a second one for the same person and profile
   * throws `SlicerEndpointExistsError`.
   */
  async create(
    printerProfileId: string,
    userId: string,
  ): Promise<{ endpoint: SlicerEndpoint; key: string }> {
    const key = newKey();
    try {
      const row = await this.#db
        .insertInto('slicer_endpoints')
        .values({
          printer_profile_id: printerProfileId,
          user_id: userId,
          segment: randomBytes(12).toString('base64url'),
          key_hash: hash(key),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return { endpoint: toEndpoint(row), key };
    } catch (error) {
      if ((error as { constraint?: string }).constraint === 'slicer_endpoints_profile_user_key') {
        throw new SlicerEndpointExistsError();
      }
      throw error;
    }
  }

  /**
   * Gives the owner's address a new key, so the old one fails from now; null for an unknown address or
   * one of another person.
   */
  async replaceKey(
    id: string,
    userId: string,
    at: Date,
  ): Promise<{ endpoint: SlicerEndpoint; key: string } | null> {
    const key = newKey();
    const row = await this.#db
      .updateTable('slicer_endpoints')
      .set({ key_hash: hash(key), replaced_at: at })
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .returningAll()
      .executeTakeFirst();
    return row === undefined ? null : { endpoint: toEndpoint(row), key };
  }

  /** A person's own addresses, oldest first. */
  async list(userId: string): Promise<SlicerEndpoint[]> {
    const rows = await this.#db
      .selectFrom('slicer_endpoints')
      .selectAll()
      .where('user_id', '=', userId)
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

  /** The address at this segment whose key this is; null for a wrong key or address. */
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

  /** Records that a file came through the address. */
  async touch(id: string, at: Date): Promise<void> {
    await this.#db
      .updateTable('slicer_endpoints')
      .set({ last_file_at: at })
      .where('id', '=', id)
      .execute();
  }

  /** Deletes the owner's address; false when they have none with this id. */
  async delete(id: string, userId: string): Promise<boolean> {
    const result = await this.#db
      .deleteFrom('slicer_endpoints')
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return Number(result.numDeletedRows) > 0;
  }
}
