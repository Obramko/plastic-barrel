import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('customers')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('archived_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`create unique index customers_name_unique on customers (lower(name))`.execute(db);
  await describeTable(
    db,
    'customers',
    'Someone the farm makes products for (M2a spec 2.3). Products and orders may name one.',
    {
      id: 'Identifier.',
      name: 'Name shown to people, unique without regard to case, such as "Whisker shop".',
      archived_at:
        'When the customer was archived; null while active. A customer that anything refers to is archived, never deleted.',
      created_at: 'When the customer was added.',
    },
  );

  await db.schema
    .createTable('parts')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('image_id', 'text', (col) =>
      col.references('stored_files.sha256').onDelete('restrict'),
    )
    .addColumn('archived_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await describeTable(
    db,
    'parts',
    'A printable piece, such as the handle of a cat wand toy (M2a spec 2.1). Its picture is a stored file with consumer part and role picture.',
    {
      id: 'Identifier.',
      name: 'Name shown to people, such as "Feather clip A".',
      image_id:
        'The picture of the part, a stored file used with consumer part and role picture; null for none.',
      archived_at:
        'When the part was archived; null while active. An archived part goes on no new BOM line or order. A part that anything refers to is archived, never deleted.',
      created_at: 'When the part was added.',
    },
  );

  await db.schema
    .createTable('part_roles')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id').onDelete('cascade'))
    .addColumn('name', 'text', (col) => col.notNull().defaultTo(''))
    .addColumn('position', 'integer', (col) => col.notNull())
    .addUniqueConstraint('part_roles_part_position', ['part_id', 'position'])
    .execute();
  await describeTable(
    db,
    'part_roles',
    'A colour of a part, called a role in the code (M2a spec 2.1): the laser mouse has "body" and "ears". Every part has at least one.',
    {
      id: 'Identifier; orders, plate versions and stock name the role by it.',
      part_id: 'The part. Deleting the part deletes its roles.',
      name: 'Name shown to people; empty only while the part has this one role.',
      position: 'The order of the role within its part, from 0, unique per part.',
    },
  );

  await db.schema
    .createTable('products')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('customer_id', 'uuid', (col) => col.references('customers.id'))
    .addColumn('archived_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    .execute();
  await describeTable(
    db,
    'products',
    'A kit of parts, such as the cat wand toy made of a handle and two feather clips (M2a spec 2.2).',
    {
      id: 'Identifier.',
      name: 'Name shown to people, such as "Cat wand toy".',
      customer_id:
        'The customer the product is made for, which a new order takes; null for none. A customer a product names cannot be deleted.',
      archived_at:
        'When the product was archived; null while active. An archived product goes in no new order.',
      created_at: 'When the product was added.',
    },
  );

  await db.schema
    .createTable('bom_lines')
    .addColumn('product_id', 'uuid', (col) =>
      col.notNull().references('products.id').onDelete('cascade'),
    )
    .addColumn('part_id', 'uuid', (col) => col.notNull().references('parts.id'))
    .addColumn('quantity', 'integer', (col) => col.notNull().check(sql`quantity > 0`))
    .addColumn('margin_kind', 'text', (col) => col.check(sql`margin_kind in ('percent', 'count')`))
    .addColumn('margin_value', 'integer', (col) => col.check(sql`margin_value >= 0`))
    .addPrimaryKeyConstraint('bom_lines_pkey', ['product_id', 'part_id'])
    .addCheckConstraint(
      'bom_lines_margin_whole',
      sql`(margin_kind is null) = (margin_value is null)`,
    )
    .execute();
  await describeTable(
    db,
    'bom_lines',
    'A line of a product: a part, how many go in one kit and the margin printed on top (M2a spec 2.2). A part appears once per product.',
    {
      product_id: 'The product. Deleting the product deletes its lines.',
      part_id: 'The part. A part on a line cannot be deleted, only archived.',
      quantity: 'How many of the part go in one kit, at least 1.',
      margin_kind:
        'percent for a share of the batch, rounded up, or count for a fixed number per batch; null for no margin.',
      margin_value:
        'The percentage or the count, 0 or more; null exactly when margin_kind is null.',
    },
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('bom_lines').execute();
  await db.schema.dropTable('products').execute();
  await db.schema.dropTable('part_roles').execute();
  await db.schema.dropTable('parts').execute();
  await db.schema.dropTable('customers').execute();
}
