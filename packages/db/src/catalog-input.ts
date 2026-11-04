import type { CatalogSnapshot, SpoolmanFilament } from '@plastic-barrel/core';
import type { Kysely } from 'kysely';
import { ColourRepository } from './colours.ts';
import type { Database } from './database.ts';
import type { FileStore } from './files/store.ts';
import { loadBook } from './order-book-store.ts';
import { PartRepository } from './parts.ts';
import { PlateRepository } from './plates.ts';

/** Reads what the scheduler's catalog input is built from (M2a spec section 7). */
export class CatalogInputRepository {
  readonly #db: Kysely<Database>;
  readonly #plates: PlateRepository;
  readonly #parts: PartRepository;
  readonly #colours: ColourRepository;

  constructor(db: Kysely<Database>, files: FileStore) {
    this.#db = db;
    this.#plates = new PlateRepository(db, files);
    this.#parts = new PartRepository(db, files);
    this.#colours = new ColourRepository(db);
  }

  /** The plates that are not archived, every part, the filament profiles and the order book. */
  async snapshot(filaments: SpoolmanFilament[] | null): Promise<CatalogSnapshot> {
    const [plates, parts, profiles, book] = await Promise.all([
      this.#plates.list({ archived: false }),
      this.#parts.list(),
      this.#colours.listProfiles(),
      loadBook(this.#db, filaments),
    ]);
    return {
      plates: plates.map(({ versions, ...plate }) => ({ plate, versions })),
      parts,
      profiles: new Map(
        profiles.map((profile) => [
          profile.id,
          { material: profile.material, filamentIds: profile.filamentIds },
        ]),
      ),
      book,
    };
  }
}
