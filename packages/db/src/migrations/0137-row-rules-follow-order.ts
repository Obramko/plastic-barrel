import type { Kysely } from 'kysely';
import { describeTable } from './comments.ts';

const BEFORE =
  'The colour rule of one colour (role) of a part in a row (scheduler rethink spec 5.1, 9.3), the kind an order has. A row put into a queue from an order gets a copy of the order’s rules; a later change of the order does not change it. A colour without a rule accepts any filament of the plate’s material.';

/** A change of an order's colour rules now reaches its rows in queues (scheduler rethink spec 9.3). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await describeTable(
    db,
    'queue_row_colour_rules',
    'The colour rule of one colour (role) of a part in a row (scheduler rethink spec 5.1, 9.3), the kind an order has. A row put into a queue from an order gets a copy of the order’s rules; a later change of the order’s rules of a part replaces the copy while the row still holds it, and a row whose rules a person changed keeps them. A colour without a rule accepts any filament of the plate’s material.',
    {},
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await describeTable(db, 'queue_row_colour_rules', BEFORE, {});
}
