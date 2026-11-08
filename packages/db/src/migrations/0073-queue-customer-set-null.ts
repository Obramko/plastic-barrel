import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

const QUEUES_DESCRIPTION =
  'A queue of orders and the printers that serve it (M2c spec 3.4). Priorities run 1 to n with no gaps; a higher queue gets free stock and printers first (spec 3.3).';

const CUSTOMER_BEFORE = "The customer whose queue it is; null for a queue of everyone's work.";
const CUSTOMER_AFTER =
  "The customer whose queue it is; null for a queue of everyone's work. Deleting the customer clears it.";

/**
 * The customer on a queue is only a label (M2c spec 3.2): deleting the customer clears it from its
 * queues instead of failing on the foreign key.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table queues drop constraint queues_customer_id_fkey`.execute(db);
  await sql`alter table queues add constraint queues_customer_id_fkey
    foreign key (customer_id) references customers (id) on delete set null`.execute(db);
  await describeTable(db, 'queues', QUEUES_DESCRIPTION, {
    customer_id: CUSTOMER_AFTER,
  });
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table queues drop constraint queues_customer_id_fkey`.execute(db);
  await sql`alter table queues add constraint queues_customer_id_fkey
    foreign key (customer_id) references customers (id)`.execute(db);
  await describeTable(db, 'queues', QUEUES_DESCRIPTION, { customer_id: CUSTOMER_BEFORE });
}
