import type {
  UploadAnalysis,
  UploadProposal,
  UploadReason,
  UploadSource,
} from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql, type Transaction } from 'kysely';
import type { Database, PlateUploadsTable } from './database.ts';
import type { FileStore } from './files/store.ts';

export type UploadState = 'waiting' | 'confirmed' | 'discarded' | 'one_off';

/** The slicer plate a file was sent from by a farm plugin (OrcaSlicer plugin design, release 2). */
export interface UploadSlicerPlate {
  projectName: string;
  plateKey: string;
  /** The send asked to link the slicer plate to the plate the file goes to. */
  remember: boolean;
  /** The new plate the send asked for; null when it named none. */
  newPlateName: string | null;
  /**
   * The send asked for the new plate to be a service plate (plain printing 9.2); missing on uploads
   * stored before it could.
   */
  service?: boolean;
}

/** An upload of M2b spec 2.1, as stored. */
export interface PlateUpload {
  id: string;
  originalName: string;
  source: UploadSource;
  sentBy: string | null;
  slicerEndpointId: string | null;
  sourcePrinterId: string | null;
  sourcePath: string | null;
  sha256: string;
  thumbnailSha256: string | null;
  /** The slicer project added to the upload, used with role `project`; null when none was. */
  projectSha256: string | null;
  printRequested: boolean;
  /** The slicer plate the file was sent from; null for a file sent otherwise. */
  slicerPlate: UploadSlicerPlate | null;
  analysis: UploadAnalysis;
  proposal: UploadProposal;
  reasons: UploadReason[];
  state: UploadState;
  versionId: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  decidedBy: string | null;
}

export interface NewUpload {
  originalName: string;
  source: UploadSource;
  sentBy: string | null;
  slicerEndpointId: string | null;
  sourcePrinterId?: string | null;
  sourcePath?: string | null;
  sha256: string;
  thumbnailSha256: string | null;
  printRequested: boolean;
  slicerPlate?: UploadSlicerPlate | null;
  analysis: UploadAnalysis;
  proposal: UploadProposal;
  reasons: UploadReason[];
}

/** A one-off upload with what its runs say, for the list of one-off files (plain printing 4.1). */
export interface OneOffUpload {
  upload: PlateUpload;
  /** Every run of the file, open or ended. */
  runCount: number;
  /** The run that has not ended; the file has at most one open run at a time on any printer. */
  openRun: {
    id: string;
    printerId: string | null;
    printerName: string;
    state: string;
    startedAt: Date;
  } | null;
  /** The ended run that ended last; null when none has ended. */
  lastRun: { endedAt: Date; printerName: string } | null;
  /** The runs that ended complete: a cancelled or failed run did not print the file. */
  printedCount: number;
  /** The complete run that ended last; null when none has. */
  lastPrinted: { endedAt: Date; printerName: string } | null;
}

/** A decision on an upload that is no longer waiting. */
export class UploadStateError extends Error {
  readonly state: UploadState;

  constructor(state: UploadState) {
    super(`The upload is ${state} already`);
    this.state = state;
  }
}

const CONSUMER = 'plate_upload';

function toUpload(row: Selectable<PlateUploadsTable>): PlateUpload {
  return {
    id: row.id,
    originalName: row.original_name,
    source: row.source as UploadSource,
    sentBy: row.sent_by,
    slicerEndpointId: row.slicer_endpoint_id,
    sourcePrinterId: row.source_printer_id,
    sourcePath: row.source_path,
    sha256: row.sha256,
    thumbnailSha256: row.thumbnail_sha256,
    projectSha256: row.project_sha256,
    printRequested: row.print_requested,
    slicerPlate: (row.slicer_plate as UploadSlicerPlate | null) ?? null,
    analysis: row.analysis as UploadAnalysis,
    proposal: row.proposal as UploadProposal,
    reasons: row.reasons as UploadReason[],
    state: row.state as UploadState,
    versionId: row.version_id,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
  };
}

/**
 * Uploads that wait to become plate versions (M2b spec 2.1, 2.4). An upload uses its file with
 * consumer `plate_upload` and role `original`, and its thumbnail with role `thumbnail`, until it is
 * confirmed or discarded.
 */
export class PlateUploadRepository {
  readonly #db: Kysely<Database>;
  readonly #files: FileStore;

  constructor(db: Kysely<Database>, files: FileStore) {
    this.#db = db;
    this.#files = files;
  }

  /** Runs `work` in one transaction, for a confirmation that writes a plate, a version and the upload. */
  transaction<T>(work: (trx: Transaction<Database>) => Promise<T>): Promise<T> {
    return this.#db.transaction().execute(work);
  }

  async create(input: NewUpload): Promise<PlateUpload> {
    return this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('plate_uploads')
        .values({
          original_name: input.originalName,
          source: input.source,
          sent_by: input.sentBy,
          slicer_endpoint_id: input.slicerEndpointId,
          source_printer_id: input.sourcePrinterId ?? null,
          source_path: input.sourcePath ?? null,
          sha256: input.sha256,
          thumbnail_sha256: input.thumbnailSha256,
          print_requested: input.printRequested,
          slicer_plate:
            input.slicerPlate === undefined || input.slicerPlate === null
              ? null
              : JSON.stringify(input.slicerPlate),
          analysis: JSON.stringify(input.analysis),
          proposal: JSON.stringify(input.proposal),
          reasons: input.reasons,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.#files.attach(trx, {
        sha256: input.sha256,
        consumer: CONSUMER,
        refId: row.id,
        role: 'original',
      });
      if (input.thumbnailSha256 !== null) {
        await this.#files.attach(trx, {
          sha256: input.thumbnailSha256,
          consumer: CONSUMER,
          refId: row.id,
          role: 'thumbnail',
        });
      }
      return toUpload(row);
    });
  }

  async get(id: string): Promise<PlateUpload | null> {
    const row = await this.#db
      .selectFrom('plate_uploads')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toUpload(row);
  }

  /** Uploads newest first, in one state or all. */
  async list(options: { state?: UploadState } = {}): Promise<PlateUpload[]> {
    let query = this.#db.selectFrom('plate_uploads').selectAll();
    if (options.state !== undefined) query = query.where('state', '=', options.state);
    const rows = await query.orderBy('created_at', 'desc').orderBy('id').execute();
    return rows.map(toUpload);
  }

  async waitingCount(): Promise<number> {
    const row = await this.#db
      .selectFrom('plate_uploads')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('state', '=', 'waiting')
      .executeTakeFirstOrThrow();
    return Number(row.count);
  }

  /** The upload a version was made from; null for a version made otherwise, such as by the seed. */
  /** The file name each plate's newest version with a file came from, by plate id. */
  async lastFileNames(): Promise<Map<string, string>> {
    const rows = await this.#db
      .selectFrom('plate_uploads')
      .innerJoin('plate_versions', 'plate_versions.id', 'plate_uploads.version_id')
      .select(['plate_versions.plate_id', 'plate_uploads.original_name'])
      .distinctOn('plate_versions.plate_id')
      .orderBy('plate_versions.plate_id')
      .orderBy('plate_versions.number', 'desc')
      .execute();
    return new Map(rows.map((row) => [row.plate_id, row.original_name]));
  }

  async byVersion(versionId: string): Promise<PlateUpload | null> {
    const row = await this.#db
      .selectFrom('plate_uploads')
      .selectAll()
      .where('version_id', '=', versionId)
      .executeTakeFirst();
    return row === undefined ? null : toUpload(row);
  }

  /** The oldest waiting upload of these bytes, so the same file sent twice waits once. */
  async findWaitingBySha(sha256: string): Promise<PlateUpload | null> {
    const row = await this.#db
      .selectFrom('plate_uploads')
      .selectAll()
      .where('sha256', '=', sha256)
      .where('state', '=', 'waiting')
      .orderBy('created_at')
      .executeTakeFirst();
    return row === undefined ? null : toUpload(row);
  }

  /**
   * The oldest one-off upload of these bytes for the printer profile (null: for no known profile),
   * so the same file printed once again stays one file (plain printing 2.1). A discarded one does not
   * count.
   */
  async findOneOffBySha(sha256: string, profileId: string | null): Promise<PlateUpload | null> {
    const profile = sql<string | null>`proposal->>'profileId'`;
    const row = await this.#db
      .selectFrom('plate_uploads')
      .selectAll()
      .where('sha256', '=', sha256)
      .where('state', '=', 'one_off')
      .where((eb) => (profileId === null ? eb(profile, 'is', null) : eb(profile, '=', profileId)))
      .orderBy('created_at')
      .executeTakeFirst();
    return row === undefined ? null : toUpload(row);
  }

  /**
   * Records the version a confirmation made, in its transaction, and releases the upload's files;
   * the version holds them now. A one-off upload's runs and its files on printers belong to the
   * version from then on (plain printing 8.2); they keep their `upload_id`. Such a file holds the
   * original without the version's marker, so it becomes an `adopted` file of the version, as one
   * imported from the printer: a start there may print it, a copy the farm uploads wins over it and
   * the file may be moved to the template's path. One that is neither waiting nor one-off throws
   * `UploadStateError`.
   */
  async markConfirmed(
    trx: Transaction<Database>,
    id: string,
    versionId: string,
    by: string | null,
  ): Promise<PlateUpload> {
    const row = await this.#decide(trx, id, {
      state: 'confirmed',
      version_id: versionId,
      by,
      from: ['waiting', 'one_off'],
    });
    await this.#files.detach(trx, { consumer: CONSUMER, refId: id });
    await trx
      .updateTable('print_runs')
      .set({ version_id: versionId })
      .where('upload_id', '=', id)
      .execute();
    await trx
      .updateTable('printer_files')
      .set({ version_id: versionId, origin: 'adopted' })
      .where('upload_id', '=', id)
      .execute();
    return row;
  }

  /**
   * Gives a waiting or one-off upload its slicer project, replacing one it had, or takes it away with
   * null; the replaced bytes go once nothing else uses them. One that is confirmed or discarded throws
   * `UploadStateError`.
   */
  async setProject(id: string, sha256: string | null): Promise<PlateUpload> {
    const { upload, released } = await this.#db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom('plate_uploads')
        .select('state')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (current === undefined) throw new UploadNotFoundError(id);
      if (current.state !== 'waiting' && current.state !== 'one_off') {
        throw new UploadStateError(current.state as UploadState);
      }
      const released = await this.#files.detach(trx, {
        consumer: CONSUMER,
        refId: id,
        role: 'project',
      });
      if (sha256 !== null) {
        await this.#files.attach(trx, { sha256, consumer: CONSUMER, refId: id, role: 'project' });
      }
      const row = await trx
        .updateTable('plate_uploads')
        .set({ project_sha256: sha256 })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return { upload: toUpload(row), released: released.filter((hash) => hash !== sha256) };
    });
    await this.#files.purge(released);
    return upload;
  }

  /**
   * Makes a waiting upload one-off (plain printing 2.1): it keeps its file, thumbnail, project and
   * reading, settings included, and who decided and when is recorded. One that is not waiting throws
   * `UploadStateError`.
   */
  async makeOneOff(id: string, by: string | null): Promise<PlateUpload> {
    return this.#db.transaction().execute((trx) =>
      this.#decide(trx, id, {
        state: 'one_off',
        version_id: null,
        by,
        from: ['waiting'],
        keepSettings: true,
      }),
    );
  }

  /** One-off uploads newest first, each with the count and state of its runs. */
  async listOneOff(): Promise<OneOffUpload[]> {
    const uploads = await this.list({ state: 'one_off' });
    if (uploads.length === 0) return [];
    const runs = await this.#db
      .selectFrom('print_runs')
      .select([
        'id',
        'upload_id',
        'printer_id',
        'printer_name',
        'state',
        'outcome',
        'created_at',
        'reached_at',
      ])
      .where(
        'upload_id',
        'in',
        uploads.map((upload) => upload.id),
      )
      .orderBy('created_at')
      .execute();
    return uploads.map((upload) => {
      const own = runs.filter((run) => run.upload_id === upload.id);
      const open = own.find((run) => run.state !== 'ended');
      let lastRun: OneOffUpload['lastRun'] = null;
      let lastPrinted: OneOffUpload['lastPrinted'] = null;
      let printedCount = 0;
      for (const run of own) {
        if (run.state !== 'ended') continue;
        const reached = (run.reached_at as Record<string, string>).ended;
        const endedAt = reached === undefined ? run.created_at : new Date(reached);
        if (lastRun === null || endedAt >= lastRun.endedAt) {
          lastRun = { endedAt, printerName: run.printer_name };
        }
        if (run.outcome !== 'complete') continue;
        printedCount += 1;
        if (lastPrinted === null || endedAt >= lastPrinted.endedAt) {
          lastPrinted = { endedAt, printerName: run.printer_name };
        }
      }
      return {
        upload,
        runCount: own.length,
        printedCount,
        lastPrinted,
        openRun:
          open === undefined
            ? null
            : {
                id: open.id,
                printerId: open.printer_id,
                printerName: open.printer_name,
                state: open.state,
                startedAt: open.created_at,
              },
        lastRun,
      };
    });
  }

  /**
   * Discards a waiting or one-off upload and deletes its files when nothing else uses them. The runs
   * of a one-off file keep their `upload_id`, path and name.
   */
  async markDiscarded(id: string, by: string | null): Promise<PlateUpload> {
    const { upload, released } = await this.#db.transaction().execute(async (trx) => {
      const upload = await this.#decide(trx, id, {
        state: 'discarded',
        version_id: null,
        by,
        from: ['waiting', 'one_off'],
      });
      return { upload, released: await this.#files.detach(trx, { consumer: CONSUMER, refId: id }) };
    });
    await this.#files.purge(released);
    return upload;
  }

  async #decide(
    trx: Transaction<Database>,
    id: string,
    decision: {
      state: UploadState;
      version_id: string | null;
      by: string | null;
      /** The states the upload may be in; default waiting only. */
      from?: UploadState[];
      keepSettings?: boolean;
    },
  ): Promise<PlateUpload> {
    const current = await trx
      .selectFrom('plate_uploads')
      .select('state')
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (current === undefined) throw new UploadNotFoundError(id);
    if (!(decision.from ?? ['waiting']).includes(current.state as UploadState)) {
      throw new UploadStateError(current.state as UploadState);
    }
    const row = await trx
      .updateTable('plate_uploads')
      .set({
        state: decision.state,
        version_id: decision.version_id,
        decided_at: sql<Date>`now()`,
        decided_by: decision.by,
        // The settings ride on a waiting upload; a confirmed one has given them to its version, a
        // one-off one keeps them for its start.
        ...(decision.keepSettings === true ? {} : { analysis: sql<string>`analysis - 'settings'` }),
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    return toUpload(row);
  }
}

/** No upload has this id. */
export class UploadNotFoundError extends Error {
  constructor(id: string) {
    super(`No upload ${id}`);
  }
}
