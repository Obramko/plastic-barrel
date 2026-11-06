import type { PrinterFileRecord } from '@plastic-barrel/core';
import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

/** The files the manager knows on each printer (M2b spec 3.2). */
export class PrinterFileRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async forPrinter(printerId: string): Promise<PrinterFileRecord[]> {
    const rows = await this.#db
      .selectFrom('printer_files as file')
      .leftJoin('plate_versions as version', 'version.id', 'file.version_id')
      .select([
        'file.path',
        'file.version_id',
        'version.plate_id',
        'file.sha256',
        'file.size_bytes',
        'file.modified_at',
        'file.origin',
      ])
      .where('file.printer_id', '=', printerId)
      .orderBy('file.path')
      .execute();
    return rows.map((row) => ({
      path: row.path,
      versionId: row.version_id,
      plateId: row.plate_id,
      sha256: row.sha256,
      sizeBytes: Number(row.size_bytes),
      modifiedAt: row.modified_at,
      origin: row.origin as PrinterFileRecord['origin'],
    }));
  }

  /** Records a file, replacing any row at that path. */
  async record(printerId: string, record: PrinterFileRecord, uploadedAt: Date): Promise<void> {
    const values = {
      version_id: record.versionId,
      sha256: record.sha256,
      size_bytes: record.sizeBytes,
      modified_at: record.modifiedAt,
      uploaded_at: uploadedAt,
      origin: record.origin,
    };
    await this.#db
      .insertInto('printer_files')
      .values({ printer_id: printerId, path: record.path, ...values })
      .onConflict((oc) => oc.columns(['printer_id', 'path']).doUpdateSet(values))
      .execute();
  }

  /** Forgets a file, as after it moved. */
  async forget(printerId: string, path: string): Promise<void> {
    await this.#db
      .deleteFrom('printer_files')
      .where('printer_id', '=', printerId)
      .where('path', '=', path)
      .execute();
  }

  /** The paths the manager recorded on a printer, what the write guard lets it move. */
  async paths(printerId: string): Promise<Set<string>> {
    const rows = await this.#db
      .selectFrom('printer_files')
      .select('path')
      .where('printer_id', '=', printerId)
      .execute();
    return new Set(rows.map((row) => row.path));
  }
}
