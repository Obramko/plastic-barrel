import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type Kysely, sql } from 'kysely';

export interface ImageFilesOptions {
  /** `PB_FILES_DIR`: the folder of the disk backend. Needed only when there are pictures to move. */
  filesDir?: string;
}

const BATCH = 100;
const VOLUME_MARKER = '.plastic-barrel-volume';

const IMAGES_KEPT =
  'Pictures from before file storage: a read-only copy of what migration 0029 moved to the file storage, kept until a later release has seen every copy. Nothing writes here.';
const IMAGES_BEFORE =
  'Pictures the manager serves itself: model pictures and printer photos, stored once per content.';

// This migration writes the volume itself instead of using the file store, so that later changes
// of the store cannot change what it does. The layout is the store's: blobs/ab/cd/<sha256>.

function blobPath(filesDir: string, sha256: string): string {
  return join(filesDir, 'blobs', sha256.slice(0, 2), sha256.slice(2, 4), sha256);
}

function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The bytes at `path` if they are there, else null. */
async function readIfThere(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return null;
    throw error;
  }
}

async function syncDir(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Puts the bytes at their place on the volume unless a correct copy is there, then reads them back
 * and checks their hash. A broken copy left by a crash is replaced.
 */
async function writeBlob(filesDir: string, sha256: string, bytes: Buffer): Promise<void> {
  const target = blobPath(filesDir, sha256);
  const present = await readIfThere(target);
  if (present !== null && sha256Of(present) === sha256) return;
  const tmp = join(filesDir, 'tmp');
  await mkdir(tmp, { recursive: true });
  const temp = join(tmp, `migrate-${randomBytes(8).toString('hex')}`);
  const handle = await open(temp, 'wx');
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await mkdir(dirname(target), { recursive: true });
  await rename(temp, target);
  // The commit that points the rows at the file follows; the rename and the new folders must
  // survive a power cut by then, even on a volume apart from PostgreSQL's.
  for (const folder of [dirname(target), dirname(dirname(target)), join(filesDir, 'blobs')]) {
    await syncDir(folder);
  }
  const written = await readIfThere(target);
  if (written === null || sha256Of(written) !== sha256) {
    throw new Error(`The copy of picture ${sha256} on the volume does not match it`);
  }
}

/**
 * Marks the folder as this farm's volume before the first file goes there, the way the disk backend
 * does at start: the marker names the volume id kept in `system_state`. A folder marked for another
 * farm stops the migration.
 */
async function claimVolume(db: Kysely<unknown>, filesDir: string): Promise<void> {
  await sql`insert into system_state (key, value) values ('files_volume', ${JSON.stringify(randomUUID())})
    on conflict (key) do nothing`.execute(db);
  const { rows } = await sql<{ value: unknown }>`select value from system_state
    where key = 'files_volume'`.execute(db);
  const id = String(rows[0]?.value);
  const markerPath = join(filesDir, VOLUME_MARKER);
  const marker = (await readIfThere(markerPath))?.toString('utf8').trim() ?? null;
  if (marker === id) return;
  if (marker !== null) {
    throw new Error(
      `PB_FILES_DIR (${filesDir}) holds the files of another farm: its marker names volume ${marker}, this database expects ${id}; nothing was moved`,
    );
  }
  await mkdir(filesDir, { recursive: true });
  const handle = await open(markerPath, 'wx');
  try {
    await handle.writeFile(`${id}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await syncDir(filesDir);
}

async function comment(db: Kysely<unknown>, column: string, text: string): Promise<void> {
  await sql`comment on column ${sql.ref(column)} is ${sql.lit(text)}`.execute(db);
}

/**
 * Moves the pictures of printer models and the photos of printers out of PostgreSQL onto the
 * volume of the file storage (file storage design, section 10). `images.id` is already the SHA-256
 * of the bytes, so every address stays the same. Each file is written, read back and checked
 * before the rows point at it. `images` stays as a read-only copy, so a lost volume can be refilled
 * from it; a later release drops it.
 */
export async function up(db: Kysely<unknown>, options: ImageFilesOptions = {}): Promise<void> {
  const { rows } = await sql<{ n: number }>`select count(*)::int as n from images`.execute(db);
  if ((rows[0]?.n ?? 0) > 0) {
    const filesDir = options.filesDir;
    if (filesDir === undefined || filesDir === '') {
      throw new Error('PB_FILES_DIR must be set to move the pictures out of the database');
    }
    await claimVolume(db, filesDir);
    // Ids come in pages and bytes one picture at a time: a page of phone photos would not fit in
    // the memory of a small machine.
    let after = '';
    for (;;) {
      const page = await sql<{ id: string }>`
        select id from images where id > ${after} order by id limit ${BATCH}`.execute(db);
      if (page.rows.length === 0) break;
      for (const { id } of page.rows) {
        const { rows: picture } = await sql<{ bytes: Buffer }>`
          select bytes from images where id = ${id}`.execute(db);
        const bytes = picture[0]?.bytes as Buffer;
        if (sha256Of(bytes) !== id) {
          throw new Error(`Picture ${id} does not match its SHA-256; nothing was moved`);
        }
        await writeBlob(filesDir, id, bytes);
      }
      after = page.rows.at(-1)?.id as string;
    }
  }

  await sql`
    insert into stored_files (sha256, backend, size_bytes, media_type, created_at, touched_at)
    select id, 'disk', octet_length(bytes), media_type, created_at, created_at from images
    on conflict (sha256) do nothing`.execute(db);
  await sql`
    insert into file_usage (sha256, consumer, ref_id, role)
    select image_id, 'printer', id::text, 'photo' from printers where image_id is not null
    on conflict do nothing`.execute(db);
  await sql`
    insert into file_usage (sha256, consumer, ref_id, role)
    select image_id, 'printer_model', id::text, 'photo' from printer_models where image_id is not null
    on conflict do nothing`.execute(db);

  for (const table of ['printers', 'printer_models']) {
    await sql`alter table ${sql.table(table)} drop constraint ${sql.ref(`${table}_image_id_fkey`)}`.execute(
      db,
    );
    await sql`alter table ${sql.table(table)} add constraint ${sql.ref(`${table}_image_id_fkey`)}
      foreign key (image_id) references stored_files (sha256) on delete restrict`.execute(db);
  }
  await comment(
    db,
    'printer_models.image_id',
    'The model’s picture, a file in `stored_files` used as `printer_model` / `photo`; null for none.',
  );
  await comment(
    db,
    'printers.image_id',
    'A photo uploaded for this printer, a file in `stored_files` used as `printer` / `photo`; null shows its model’s picture.',
  );
  await sql`comment on table images is ${sql.lit(IMAGES_KEPT)}`.execute(db);
}

/**
 * Points the pictures back at `images`, first copying in those stored since the move. A picture
 * that cannot be read back stops it with nothing changed.
 */
export async function down(db: Kysely<unknown>, options: ImageFilesOptions = {}): Promise<void> {
  const { rows: missing } = await sql<{ sha256: string; backend: string; media_type: string }>`
    select distinct f.sha256, f.backend, f.media_type
    from file_usage u join stored_files f using (sha256)
    where u.consumer in ('printer', 'printer_model') and u.role = 'photo'
      and not exists (select 1 from images i where i.id = f.sha256)`.execute(db);
  for (const file of missing) {
    let bytes: Buffer | null = null;
    if (file.backend === 'database') {
      const { rows } = await sql<{ bytes: Buffer }>`
        select bytes from stored_file_bytes where sha256 = ${file.sha256}`.execute(db);
      bytes = rows[0]?.bytes ?? null;
    } else if (options.filesDir !== undefined && options.filesDir !== '') {
      bytes = await readIfThere(blobPath(options.filesDir, file.sha256));
    }
    if (bytes === null || sha256Of(bytes) !== file.sha256) {
      throw new Error(
        `Picture ${file.sha256} could not be read back from the file storage; set PB_FILES_DIR to the volume that holds it. Nothing was moved back.`,
      );
    }
    await sql`insert into images (id, media_type, bytes) values (${file.sha256}, ${file.media_type}, ${bytes})`.execute(
      db,
    );
  }

  for (const table of ['printers', 'printer_models']) {
    await sql`alter table ${sql.table(table)} drop constraint ${sql.ref(`${table}_image_id_fkey`)}`.execute(
      db,
    );
    await sql`alter table ${sql.table(table)} add constraint ${sql.ref(`${table}_image_id_fkey`)}
      foreign key (image_id) references images (id) on delete restrict`.execute(db);
  }
  await sql`delete from file_usage where consumer in ('printer', 'printer_model') and role = 'photo'`.execute(
    db,
  );
  await sql`
    delete from stored_files f
    where exists (select 1 from images i where i.id = f.sha256)
      and not exists (select 1 from file_usage u where u.sha256 = f.sha256)`.execute(db);
  await sql`comment on table images is ${sql.lit(IMAGES_BEFORE)}`.execute(db);
  await comment(db, 'printer_models.image_id', 'The model’s picture; null for none.');
  await comment(
    db,
    'printers.image_id',
    'A photo uploaded for this printer; null shows its model’s picture.',
  );
}
