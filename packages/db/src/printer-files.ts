import type { PrinterFileRecord, ServiceAction } from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import type { Database } from './database.ts';

/** The printer whose records a printer uses: the one it takes its files from, else itself. */
const folderOwner = (printerId: string) =>
  sql<string>`(select coalesce(files_from_printer_id, id) from printers where id = ${printerId})`;

/**
 * Gives one printer the records of another whose folder it now stands for. One file lies at a path,
 * so where both know the path, the later file counts. The rows of `from` stay.
 */
export async function copyFileRecords(
  trx: Kysely<Database>,
  from: string,
  to: string,
): Promise<void> {
  await sql`
    insert into printer_files
      (printer_id, path, version_id, sha256, size_bytes, modified_at, uploaded_at, origin,
       service_action, upload_id)
    select ${to}::uuid, path, version_id, sha256, size_bytes, modified_at, uploaded_at, origin,
      service_action, upload_id
    from printer_files
    where printer_id = ${from}
    on conflict (printer_id, path) do update set
      version_id = excluded.version_id,
      sha256 = excluded.sha256,
      size_bytes = excluded.size_bytes,
      modified_at = excluded.modified_at,
      uploaded_at = excluded.uploaded_at,
      origin = excluded.origin,
      service_action = excluded.service_action,
      upload_id = excluded.upload_id
    where excluded.modified_at > printer_files.modified_at
  `.execute(trx);
}

/**
 * The files the manager knows on each printer (M2b spec 3.2). A printer sharing a folder has the
 * records of the folder's owner.
 */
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
        'file.service_action',
        'file.upload_id',
      ])
      .where('file.printer_id', '=', folderOwner(printerId))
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
      ...(row.service_action === null
        ? {}
        : { serviceAction: row.service_action as ServiceAction }),
      ...(row.upload_id === null ? {} : { uploadId: row.upload_id }),
    }));
  }

  /** When the manager recorded each file of the printer's folder, by path. */
  async recordedAt(printerId: string): Promise<Map<string, Date>> {
    const rows = await this.#db
      .selectFrom('printer_files')
      .select(['path', 'uploaded_at'])
      .where('printer_id', '=', folderOwner(printerId))
      .execute();
    return new Map(rows.map((row) => [row.path, row.uploaded_at]));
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
      service_action: record.serviceAction ?? null,
      upload_id: record.uploadId ?? null,
    };
    await this.#db
      .insertInto('printer_files')
      .values({ printer_id: folderOwner(printerId), path: record.path, ...values })
      .onConflict((oc) => oc.columns(['printer_id', 'path']).doUpdateSet(values))
      .execute();
  }

  /** Forgets a file, as after it moved. */
  async forget(printerId: string, path: string): Promise<void> {
    await this.#db
      .deleteFrom('printer_files')
      .where('printer_id', '=', folderOwner(printerId))
      .where('path', '=', path)
      .execute();
  }

  /** The paths the manager recorded on a printer, what the write guard lets it move. */
  async paths(printerId: string): Promise<Set<string>> {
    const rows = await this.#db
      .selectFrom('printer_files')
      .select('path')
      .where('printer_id', '=', folderOwner(printerId))
      .execute();
    return new Set(rows.map((row) => row.path));
  }
}
