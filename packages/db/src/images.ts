import { createHash } from 'node:crypto';
import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';

export const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number];

export interface StoredImage {
  id: string;
  mediaType: ImageMediaType;
  bytes: Buffer;
}

function startsWith(bytes: Uint8Array, prefix: number[], offset = 0): boolean {
  return prefix.every((byte, index) => bytes[offset + index] === byte);
}

const ASCII = (text: string) => [...text].map((char) => char.charCodeAt(0));

/**
 * What kind of picture the bytes are, read from their signature, or null when they are none of the
 * kinds the manager serves. A declared content type is never trusted on its own.
 */
export function detectImageType(bytes: Uint8Array): ImageMediaType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, ASCII('RIFF')) && startsWith(bytes, ASCII('WEBP'), 8)) return 'image/webp';
  return null;
}

/** How long a picture nobody shows yet is kept after it was stored. */
const PRUNE_GRACE = '5 minutes';

/** Pictures stored once per content and addressed by their SHA-256 (ADR 0012). */
export class ImageRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * Stores the picture unless it is there already; returns its id. Throws for bytes that are no
   * picture. A picture stored again counts as fresh, so `prune` spares it while it is being set.
   */
  async put(bytes: Uint8Array): Promise<string> {
    const mediaType = detectImageType(bytes);
    if (mediaType === null) throw new TypeError('Not a PNG, JPEG or WebP picture');
    const id = createHash('sha256').update(bytes).digest('hex');
    await this.#db
      .insertInto('images')
      .values({ id, media_type: mediaType, bytes: Buffer.from(bytes) })
      .onConflict((oc) => oc.column('id').doUpdateSet({ created_at: sql`now()` }))
      .execute();
    return id;
  }

  async get(id: string): Promise<StoredImage | null> {
    const row = await this.#db
      .selectFrom('images')
      .select(['id', 'media_type', 'bytes'])
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined
      ? null
      : { id: row.id, mediaType: row.media_type as ImageMediaType, bytes: row.bytes };
  }

  /**
   * Deletes every picture that no model and no printer shows any more; returns how many. A picture
   * stored in the last few minutes stays: `put` and pointing a row at the picture are two steps, and
   * a prune running between them must not take the picture away.
   */
  async prune(): Promise<number> {
    const result = await sql`
      delete from images
      where images.created_at < now() - ${sql.lit(PRUNE_GRACE)}::interval
        and not exists (select 1 from printer_models where printer_models.image_id = images.id)
        and not exists (select 1 from printers where printers.image_id = images.id)
    `.execute(this.#db);
    return Number(result.numAffectedRows ?? 0n);
  }
}
