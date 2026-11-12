import type { DensityCorrection } from '@plastic-barrel/core';
import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

/** The filament densities the farm wrote to Spoolman (spec 12.3). */
export class DensityCorrectionRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Every correction, oldest first. */
  async list(): Promise<DensityCorrection[]> {
    const rows = await this.#db
      .selectFrom('filament_density_corrections')
      .selectAll()
      .orderBy('corrected_at')
      .orderBy('id')
      .execute();
    return rows.map((row) => ({
      filamentId: row.spoolman_filament_id,
      fromDensity: row.from_density,
      toDensity: row.to_density,
      at: row.corrected_at,
    }));
  }

  /** Records a density written to Spoolman; `by` is the username of whoever wrote it. */
  async record(correction: DensityCorrection & { by: string }): Promise<void> {
    await this.#db
      .insertInto('filament_density_corrections')
      .values({
        spoolman_filament_id: correction.filamentId,
        from_density: correction.fromDensity,
        to_density: correction.toDensity,
        corrected_at: correction.at,
        corrected_by: correction.by,
      })
      .execute();
  }
}
