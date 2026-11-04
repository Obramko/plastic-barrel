import type { Customer } from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql } from 'kysely';
import { CatalogRuleError, uniqueNameOrThrow } from './catalog-errors.ts';
import type { CustomersTable, Database } from './database.ts';

function toCustomer(row: Selectable<CustomersTable>): Customer {
  return { id: row.id, name: row.name, archived: row.archived_at !== null };
}

/** Customers (M2a spec 2.3); names are unique without regard to case. */
export class CustomerRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Every customer, archived ones included, by name. */
  async list(): Promise<Customer[]> {
    const rows = await this.#db
      .selectFrom('customers')
      .selectAll()
      .orderBy(sql`lower(name)`)
      .orderBy('id')
      .execute();
    return rows.map(toCustomer);
  }

  async get(id: string): Promise<Customer | null> {
    const row = await this.#db
      .selectFrom('customers')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toCustomer(row);
  }

  /** Refuses a name another customer has, in any case, with `name_taken`. */
  async create(name: string): Promise<Customer> {
    const row = await uniqueNameOrThrow('customers_name_unique', name, () =>
      this.#db.insertInto('customers').values({ name }).returningAll().executeTakeFirstOrThrow(),
    );
    return toCustomer(row);
  }

  async rename(id: string, name: string): Promise<Customer> {
    const row = await uniqueNameOrThrow('customers_name_unique', name, () =>
      this.#db
        .updateTable('customers')
        .set({ name })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirst(),
    );
    if (row === undefined) throw new CatalogRuleError('not_found', 'No such customer');
    return toCustomer(row);
  }

  async archive(id: string, archived: boolean): Promise<Customer> {
    const row = await this.#db
      .updateTable('customers')
      .set({ archived_at: archived ? sql<Date>`coalesce(archived_at, now())` : null })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    if (row === undefined) throw new CatalogRuleError('not_found', 'No such customer');
    return toCustomer(row);
  }

  /** Deletes a customer nothing refers to; one a product names is refused with `in_use`. */
  async delete(id: string): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const customer = await trx
        .selectFrom('customers')
        .select('name')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (customer === undefined) throw new CatalogRuleError('not_found', 'No such customer');
      const product = await trx
        .selectFrom('products')
        .select('name')
        .where('customer_id', '=', id)
        .orderBy('name')
        .executeTakeFirst();
      if (product !== undefined) {
        throw new CatalogRuleError(
          'in_use',
          `${customer.name} is named on products, such as ${product.name}; archive the customer instead`,
        );
      }
      const order = await trx
        .selectFrom('orders')
        .select('name')
        .where('customer_id', '=', id)
        .executeTakeFirst();
      if (order !== undefined) {
        throw new CatalogRuleError(
          'in_use',
          `${customer.name} is named on orders, such as ${order.name}; archive the customer instead`,
        );
      }
      await trx.deleteFrom('customers').where('id', '=', id).execute();
    });
  }
}
