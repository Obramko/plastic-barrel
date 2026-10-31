import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const MEDIA_TYPE = 'text/plain; charset=utf-8';
const BLOBS_KEPT =
  "Configuration contents from before file storage: a read-only copy of what migration 0028 moved to the file storage, kept until a later release drops it. Nothing writes here; a printer's rows go with the printer.";
const BLOBS_BEFORE =
  "The content of printers' configuration files, stored once per printer and SHA-256 (spec 4.15). A row goes when no version uses it any more.";
const VERSIONS =
  "Backed-up versions of each printer's configuration files (spec 4.15): one row each time a file's content changed, appeared or went. Only the newest `configBackupKeepVersions` of each file are kept.";

/**
 * Copies the configuration backups into the file storage (file storage design, section 10): each
 * content once for the whole farm, kept by the `database` backend, with one use per version. The
 * copy is checked byte for byte before the versions point at it. `config_blobs` stays as a
 * read-only copy; a later release drops it.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    insert into stored_files (sha256, backend, size_bytes, media_type, created_at, touched_at)
    select distinct on (sha256) sha256, 'database', octet_length(convert_to(content, 'UTF8')),
      ${MEDIA_TYPE}, now(), now()
    from config_blobs
    order by sha256
    on conflict (sha256) do nothing`.execute(db);
  await sql`
    insert into stored_file_bytes (sha256, bytes)
    select distinct on (sha256) sha256, convert_to(content, 'UTF8')
    from config_blobs
    order by sha256
    on conflict (sha256) do nothing`.execute(db);

  // A blob whose content does not hash to its name, or two printers' blobs that share a name but
  // not the content, would lose data in the move. Stop before anything points at the copy.
  const { rows } = await sql<{ broken: number }>`
    select count(*)::int as broken
    from config_blobs b
    left join stored_file_bytes s on s.sha256 = b.sha256
    where s.sha256 is null
      or s.bytes <> convert_to(b.content, 'UTF8')
      or encode(sha256(s.bytes), 'hex') <> b.sha256`.execute(db);
  const broken = rows[0]?.broken ?? 0;
  if (broken > 0) {
    throw new Error(
      `${broken} configuration backup contents do not match their SHA-256; nothing was moved`,
    );
  }

  await sql`alter table config_versions drop constraint config_versions_blob_fkey`.execute(db);
  await sql`alter table config_versions add constraint config_versions_sha256_fkey
    foreign key (sha256) references stored_files (sha256) on delete restrict`.execute(db);
  await sql`
    insert into file_usage (sha256, consumer, ref_id, role)
    select sha256, 'config_version', id::text, 'content'
    from config_versions
    where sha256 is not null
    on conflict do nothing`.execute(db);
  await describeTable(db, 'config_versions', VERSIONS, {
    sha256:
      'The content, a file in `stored_files` used as `config_version` / `content`; null when the file was gone.',
  });
  await sql`comment on table config_blobs is ${sql.lit(BLOBS_KEPT)}`.execute(db);
}

/**
 * Points the versions back at `config_blobs`, first adding the contents stored since the move.
 * Contents that went to the disk backend cannot be read here; the migration then stops.
 */
export async function down(db: Kysely<unknown>): Promise<void> {
  const { rows } = await sql<{ unreadable: number }>`
    select count(distinct v.sha256)::int as unreadable
    from config_versions v
    left join stored_file_bytes s on s.sha256 = v.sha256
    where v.sha256 is not null and s.sha256 is null`.execute(db);
  const unreadable = rows[0]?.unreadable ?? 0;
  if (unreadable > 0) {
    throw new Error(
      `${unreadable} configuration backup contents are not in the database; move them back before migrating down`,
    );
  }
  await sql`
    insert into config_blobs (printer_id, sha256, content)
    select distinct v.printer_id, v.sha256, convert_from(s.bytes, 'UTF8')
    from config_versions v
    join stored_file_bytes s on s.sha256 = v.sha256
    on conflict do nothing`.execute(db);
  await sql`alter table config_versions drop constraint config_versions_sha256_fkey`.execute(db);
  await sql`alter table config_versions add constraint config_versions_blob_fkey
    foreign key (printer_id, sha256) references config_blobs (printer_id, sha256)`.execute(db);
  await sql`delete from file_usage where consumer = 'config_version'`.execute(db);
  await sql`
    delete from stored_files f
    where exists (select 1 from config_blobs b where b.sha256 = f.sha256)
      and not exists (select 1 from file_usage u where u.sha256 = f.sha256)`.execute(db);
  await sql`comment on table config_blobs is ${sql.lit(BLOBS_BEFORE)}`.execute(db);
  await describeTable(db, 'config_versions', VERSIONS, {
    sha256: 'The content, in `config_blobs`; null when the file was gone.',
  });
}
