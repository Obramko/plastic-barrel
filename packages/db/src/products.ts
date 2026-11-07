import type { BomLine, Product } from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql, type Transaction } from 'kysely';
import { CatalogRuleError } from './catalog-errors.ts';
import type { BomLinesTable, Database, ProductsTable } from './database.ts';

export interface NewProduct {
  name: string;
  customerId: string | null;
  lines: BomLine[];
}

/** What a product change sets; `lines` replaces the whole list. */
export type ProductChanges = Partial<NewProduct>;

export interface ProductListOptions {
  /** True for archived products only, false for active ones only; every product when left out. */
  archived?: boolean;
}

function toLine(row: Selectable<BomLinesTable>): BomLine {
  return {
    partId: row.part_id,
    quantity: row.quantity,
    margin:
      row.margin_kind === null || row.margin_value === null
        ? null
        : { kind: row.margin_kind, value: row.margin_value },
  };
}

async function linesOf(
  db: Kysely<Database> | Transaction<Database>,
  productIds: string[],
): Promise<Map<string, BomLine[]>> {
  const lines = new Map<string, BomLine[]>(productIds.map((id) => [id, []]));
  if (productIds.length === 0) return lines;
  const rows = await db
    .selectFrom('bom_lines')
    .innerJoin('parts', 'parts.id', 'bom_lines.part_id')
    .selectAll('bom_lines')
    .where('bom_lines.product_id', 'in', productIds)
    .orderBy(sql`lower(parts.name)`)
    .orderBy('bom_lines.part_id')
    .execute();
  for (const row of rows) lines.get(row.product_id)?.push(toLine(row));
  return lines;
}

function toProduct(row: Selectable<ProductsTable>, lines: BomLine[]): Product {
  return {
    id: row.id,
    name: row.name,
    customerId: row.customer_id,
    archived: row.archived_at !== null,
    lines,
  };
}

/** Products and their BOM lines (M2a spec 2.2). */
export class ProductRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(options: ProductListOptions = {}): Promise<Product[]> {
    let query = this.#db.selectFrom('products').selectAll();
    if (options.archived === true) query = query.where('archived_at', 'is not', null);
    if (options.archived === false) query = query.where('archived_at', 'is', null);
    const rows = await query.orderBy(sql`lower(name)`).orderBy('id').execute();
    const lines = await linesOf(
      this.#db,
      rows.map((row) => row.id),
    );
    return rows.map((row) => toProduct(row, lines.get(row.id) ?? []));
  }

  async get(id: string): Promise<Product | null> {
    return this.#read(this.#db, id);
  }

  /**
   * Creates a product. Refuses a part named on two lines (`duplicate_part`), an archived part
   * (`archived_part`) and an unknown part or customer (`unknown_part`, `unknown_customer`).
   */
  async create(input: NewProduct, within?: Transaction<Database>): Promise<Product> {
    const write = async (trx: Transaction<Database>) => {
      await this.#checkCustomer(trx, input.customerId);
      await this.#checkLines(trx, input.lines, new Set());
      const row = await trx
        .insertInto('products')
        .values({ name: input.name, customer_id: input.customerId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.#writeLines(trx, row.id, input.lines);
      return this.#readOrThrow(trx, row.id);
    };
    return within === undefined ? this.#db.transaction().execute(write) : write(within);
  }

  /** Adds lines to a product inside `trx`; a part already on it keeps its line. */
  async addLines(id: string, lines: BomLine[], trx: Transaction<Database>): Promise<void> {
    const current = await trx
      .selectFrom('products')
      .select('id')
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (current === undefined) throw new CatalogRuleError('not_found', 'No such product');
    const kept = new Set(((await linesOf(trx, [id])).get(id) ?? []).map((line) => line.partId));
    const added = lines.filter((line) => !kept.has(line.partId));
    await this.#checkLines(trx, added, new Set());
    await this.#writeLines(trx, id, added);
  }

  /**
   * Changes a product. New lines follow the rules of `create`; a part that was already on the
   * product may stay on it after it was archived.
   */
  async update(id: string, changes: ProductChanges): Promise<Product> {
    return this.#db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom('products')
        .select('id')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (current === undefined) throw new CatalogRuleError('not_found', 'No such product');
      const values: { name?: string; customer_id?: string | null } = {};
      if (changes.name !== undefined) values.name = changes.name;
      if (changes.customerId !== undefined) {
        await this.#checkCustomer(trx, changes.customerId);
        values.customer_id = changes.customerId;
      }
      if (Object.keys(values).length > 0) {
        await trx.updateTable('products').set(values).where('id', '=', id).execute();
      }
      if (changes.lines !== undefined) {
        const kept = new Set(((await linesOf(trx, [id])).get(id) ?? []).map((line) => line.partId));
        await this.#checkLines(trx, changes.lines, kept);
        await trx.deleteFrom('bom_lines').where('product_id', '=', id).execute();
        await this.#writeLines(trx, id, changes.lines);
      }
      return this.#readOrThrow(trx, id);
    });
  }

  async archive(id: string, archived: boolean): Promise<Product> {
    return this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable('products')
        .set({ archived_at: archived ? sql<Date>`coalesce(archived_at, now())` : null })
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst();
      if (row === undefined) throw new CatalogRuleError('not_found', 'No such product');
      return this.#readOrThrow(trx, id);
    });
  }

  /** Deletes a product nothing refers to (spec 3.7); its lines go with it. */
  async delete(id: string): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const product = await trx
        .selectFrom('products')
        .select('name')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (product === undefined) throw new CatalogRuleError('not_found', 'No such product');
      const order = await trx
        .selectFrom('orders')
        .select('name')
        .where('product_id', '=', id)
        .orderBy('created_at')
        .executeTakeFirst();
      if (order !== undefined) {
        throw new CatalogRuleError(
          'in_use',
          `${product.name} has orders, such as ${order.name}; archive the product instead`,
        );
      }
      await trx.deleteFrom('products').where('id', '=', id).execute();
    });
  }

  async #checkCustomer(trx: Transaction<Database>, customerId: string | null): Promise<void> {
    if (customerId === null) return;
    const customer = await trx
      .selectFrom('customers')
      .select('id')
      .where('id', '=', customerId)
      .forShare()
      .executeTakeFirst();
    if (customer === undefined) throw new CatalogRuleError('unknown_customer', 'No such customer');
  }

  /** Checks the lines; parts in `kept` were on the product before and may be archived. */
  async #checkLines(
    trx: Transaction<Database>,
    lines: BomLine[],
    kept: Set<string>,
  ): Promise<void> {
    const ids = lines.map((line) => line.partId);
    if (new Set(ids).size !== ids.length) {
      throw new CatalogRuleError('duplicate_part', 'A part appears once per product');
    }
    if (ids.length === 0) return;
    const parts = await trx
      .selectFrom('parts')
      .select(['id', 'name', 'archived_at'])
      .where('id', 'in', ids)
      .forShare()
      .execute();
    if (parts.length !== ids.length) throw new CatalogRuleError('unknown_part', 'No such part');
    const archived = parts.find((part) => part.archived_at !== null && !kept.has(part.id));
    if (archived !== undefined) {
      throw new CatalogRuleError(
        'archived_part',
        `${archived.name} is archived and cannot go on a new line`,
      );
    }
  }

  async #writeLines(trx: Transaction<Database>, productId: string, lines: BomLine[]) {
    if (lines.length === 0) return;
    await trx
      .insertInto('bom_lines')
      .values(
        lines.map((line) => ({
          product_id: productId,
          part_id: line.partId,
          quantity: line.quantity,
          margin_kind: line.margin?.kind ?? null,
          margin_value: line.margin?.value ?? null,
        })),
      )
      .execute();
  }

  async #read(db: Kysely<Database> | Transaction<Database>, id: string): Promise<Product | null> {
    const row = await db.selectFrom('products').selectAll().where('id', '=', id).executeTakeFirst();
    if (row === undefined) return null;
    const lines = await linesOf(db, [id]);
    return toProduct(row, lines.get(id) ?? []);
  }

  async #readOrThrow(trx: Transaction<Database>, id: string): Promise<Product> {
    const product = await this.#read(trx, id);
    if (product === null) throw new CatalogRuleError('not_found', 'No such product');
    return product;
  }
}
