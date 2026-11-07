import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/** A plate version on its way to printers, so that a wait outlasts a restart (M2b spec 3.3). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('distributions')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('plate_id', 'uuid', (col) =>
      col.notNull().references('plates.id').onDelete('cascade'),
    )
    .addColumn('version_id', 'uuid', (col) =>
      col.notNull().references('plate_versions.id').onDelete('cascade'),
    )
    .addColumn('started_by', 'uuid', (col) => col.references('users.id').onDelete('set null'))
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .execute();
  await db.schema
    .createIndex('distributions_plate_idx')
    .on('distributions')
    .columns(['plate_id', 'created_at'])
    .execute();
  await describeTable(
    db,
    'distributions',
    'A plate version sent to printers ahead of a start (M2b spec 3.3).',
    {
      id: 'The distribution.',
      plate_id: 'The plate of the version.',
      version_id: 'The version that goes out, the newest when it started.',
      started_by: 'The person who started it; null for one that went out by itself.',
      created_at: 'When it started.',
    },
  );
  await db.schema
    .createTable('distribution_targets')
    .addColumn('distribution_id', 'uuid', (col) =>
      col.notNull().references('distributions.id').onDelete('cascade'),
    )
    .addColumn('printer_id', 'uuid', (col) =>
      col.notNull().references('printers.id').onDelete('cascade'),
    )
    .addColumn('state', 'text', (col) =>
      col
        .notNull()
        .check(
          sql`state in ('waiting', 'sending', 'retry', 'done', 'failed', 'cancelled', 'dropped')`,
        ),
    )
    .addColumn('attempts', 'integer', (col) => col.notNull().defaultTo(0))
    .addColumn('retry_at', 'timestamptz')
    .addColumn('problem', 'text')
    .addColumn('told', 'boolean', (col) => col.notNull().defaultTo(false))
    .addColumn('updated_at', 'timestamptz', (col) => col.notNull())
    .addPrimaryKeyConstraint('distribution_targets_pk', ['distribution_id', 'printer_id'])
    .execute();
  await describeTable(
    db,
    'distribution_targets',
    'One folder a distribution sends to, named by the printer that owns it.',
    {
      distribution_id: 'The distribution.',
      printer_id: 'The printer whose folder gets the file: the folder’s owner.',
      state:
        'waiting until a printer of the folder can take it and a turn is free; sending; retry until the second try; done; failed; cancelled by a person; dropped for a newer version.',
      attempts: 'How many tries broke; the second one that breaks leaves it failed.',
      retry_at: 'When a broken upload is tried again; null otherwise.',
      problem: 'Why it failed, as a code; null otherwise.',
      told: 'Whether a notification named this failure.',
      updated_at: 'When the state last changed.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('distribution_targets').execute();
  await db.schema.dropTable('distributions').execute();
}
