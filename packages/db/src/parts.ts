import type { Part, PartRole } from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql, type Transaction } from 'kysely';
import { CatalogRuleError } from './catalog-errors.ts';
import type { Database, PartsTable } from './database.ts';
import type { FileStore } from './files/store.ts';

export interface PartListOptions {
  /** True for archived parts only, false for active ones only; every part when left out. */
  archived?: boolean;
}

/** A part as the farm keeps it. */
export interface StoredPart extends Part {
  /** The names of the parts that were merged into it, the last merged first. */
  mergedNames: string[];
}

/** Reads the names of the parts that were merged into each of these. */
async function mergedNamesOf(
  db: Kysely<Database> | Transaction<Database>,
  partIds: string[],
): Promise<Map<string, string[]>> {
  const names = new Map<string, string[]>();
  if (partIds.length === 0) return names;
  const rows = await db
    .selectFrom('part_merges')
    .select(['part_id', 'name'])
    .where('part_id', 'in', partIds)
    .orderBy('merged_at', 'desc')
    .orderBy('name')
    .execute();
  for (const { part_id, name } of rows) names.set(part_id, [...(names.get(part_id) ?? []), name]);
  return names;
}

/** Reads the roles of the parts, each list ordered by position. */
async function rolesOf(
  db: Kysely<Database> | Transaction<Database>,
  partIds: string[],
): Promise<Map<string, PartRole[]>> {
  const roles = new Map<string, PartRole[]>(partIds.map((id) => [id, []]));
  if (partIds.length === 0) return roles;
  const rows = await db
    .selectFrom('part_roles')
    .select(['id', 'part_id', 'name', 'position'])
    .where('part_id', 'in', partIds)
    .orderBy('position')
    .execute();
  for (const row of rows) {
    roles.get(row.part_id)?.push({ id: row.id, name: row.name, position: row.position });
  }
  return roles;
}

function toPart(row: Selectable<PartsTable>, roles: PartRole[], mergedNames: string[]): StoredPart {
  return {
    id: row.id,
    name: row.name,
    archived: row.archived_at !== null,
    imageId: row.image_id,
    roles,
    mergedNames,
  };
}

/**
 * Parts and their roles (M2a spec 2.1; the UI calls a role "colour of the part"). Every part keeps
 * at least one role. While a part has one role its name may stay empty; with more, every role has a
 * name (plan R19). Role changes lock the part's row, so two of them never interleave.
 */
export class PartRepository {
  readonly #db: Kysely<Database>;
  readonly #files: FileStore;

  constructor(db: Kysely<Database>, files: FileStore) {
    this.#db = db;
    this.#files = files;
  }

  async list(options: PartListOptions = {}): Promise<StoredPart[]> {
    let query = this.#db.selectFrom('parts').selectAll();
    if (options.archived === true) query = query.where('archived_at', 'is not', null);
    if (options.archived === false) query = query.where('archived_at', 'is', null);
    const rows = await query.orderBy(sql`lower(name)`).orderBy('id').execute();
    const ids = rows.map((row) => row.id);
    const [roles, merged] = await Promise.all([
      rolesOf(this.#db, ids),
      mergedNamesOf(this.#db, ids),
    ]);
    return rows.map((row) => toPart(row, roles.get(row.id) ?? [], merged.get(row.id) ?? []));
  }

  async get(id: string): Promise<StoredPart | null> {
    return this.#read(this.#db, id);
  }

  /** The part that one merged into another became; null for an id no merge knows. */
  async mergedInto(oldId: string): Promise<StoredPart | null> {
    const row = await this.#db
      .selectFrom('part_merges')
      .select('part_id')
      .where('old_id', '=', oldId)
      .executeTakeFirst();
    return row === undefined ? null : this.#read(this.#db, row.part_id);
  }

  /** Creates a part with one unnamed role, in the caller's transaction when it passes one. */
  async create(name: string, within?: Transaction<Database>): Promise<StoredPart> {
    const work = async (trx: Transaction<Database>) => {
      const row = await trx
        .insertInto('parts')
        .values({ name })
        .returningAll()
        .executeTakeFirstOrThrow();
      await trx.insertInto('part_roles').values({ part_id: row.id, position: 0 }).execute();
      return this.#readOrThrow(trx, row.id);
    };
    return within === undefined ? this.#db.transaction().execute(work) : work(within);
  }

  /**
   * Gives a part a picture in the caller's transaction, only when it has none: a part made from an
   * upload takes the file's thumbnail (M2b spec 2.2). Returns whether it took it.
   */
  async pictureIfNone(trx: Transaction<Database>, id: string, sha256: string): Promise<boolean> {
    const row = await trx
      .updateTable('parts')
      .set({ image_id: sha256 })
      .where('id', '=', id)
      .where('image_id', 'is', null)
      .returning('id')
      .executeTakeFirst();
    if (row === undefined) return false;
    await this.#files.attach(trx, { sha256, consumer: 'part', refId: id, role: 'picture' });
    return true;
  }

  async rename(id: string, name: string): Promise<StoredPart> {
    return this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable('parts')
        .set({ name })
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst();
      if (row === undefined) throw new CatalogRuleError('not_found', 'No such part');
      return this.#readOrThrow(trx, id);
    });
  }

  async archive(id: string, archived: boolean): Promise<StoredPart> {
    return this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable('parts')
        .set({ archived_at: archived ? sql<Date>`coalesce(archived_at, now())` : null })
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst();
      if (row === undefined) throw new CatalogRuleError('not_found', 'No such part');
      return this.#readOrThrow(trx, id);
    });
  }

  /**
   * Deletes a part nothing refers to (spec 3.7). One on a BOM line is refused with `in_use`; it can
   * be archived instead.
   */
  async delete(id: string): Promise<void> {
    const released: string[] = [];
    await this.#db.transaction().execute(async (trx) => {
      const part = await this.#lock(trx, id);
      const product = await trx
        .selectFrom('bom_lines')
        .innerJoin('products', 'products.id', 'bom_lines.product_id')
        .select('products.name')
        .where('bom_lines.part_id', '=', id)
        .orderBy('products.name')
        .executeTakeFirst();
      if (product !== undefined) {
        throw new CatalogRuleError(
          'in_use',
          `${part.name} is on products, such as ${product.name}; archive the part instead`,
        );
      }
      const plate = await trx
        .selectFrom('plate_version_parts')
        .innerJoin('plate_versions', 'plate_versions.id', 'plate_version_parts.version_id')
        .innerJoin('plates', 'plates.id', 'plate_versions.plate_id')
        .select('plates.name')
        .where('plate_version_parts.part_id', '=', id)
        .orderBy('plates.name')
        .executeTakeFirst();
      if (plate !== undefined) {
        throw new CatalogRuleError(
          'in_use',
          `${part.name} is printed by plates, such as ${plate.name}; archive the part instead`,
        );
      }
      const order = await trx
        .selectFrom('orders')
        .select('name')
        .where((eb) =>
          eb.or([
            eb('part_id', '=', id),
            eb(
              'id',
              'in',
              eb.selectFrom('order_parts').select('order_id').where('part_id', '=', id),
            ),
          ]),
        )
        .executeTakeFirst();
      if (order !== undefined) {
        throw new CatalogRuleError(
          'in_use',
          `${part.name} is ordered, such as in ${order.name}; archive the part instead`,
        );
      }
      released.push(...(await this.#files.detach(trx, { consumer: 'part', refId: id })));
      await trx.deleteFrom('parts').where('id', '=', id).execute();
    });
    await this.#files.purge(released);
  }

  /**
   * Sets the part's picture to a stored file, or removes it with null. The old picture is released
   * and purged once nothing else uses it.
   */
  async setPicture(id: string, sha256: string | null): Promise<StoredPart> {
    const released: string[] = [];
    const part = await this.#db.transaction().execute(async (trx) => {
      await this.#lock(trx, id);
      await trx.updateTable('parts').set({ image_id: sha256 }).where('id', '=', id).execute();
      released.push(
        ...(await this.#files.detach(trx, { consumer: 'part', refId: id, role: 'picture' })),
      );
      if (sha256 !== null) {
        await this.#files.attach(trx, { sha256, consumer: 'part', refId: id, role: 'picture' });
      }
      return this.#readOrThrow(trx, id);
    });
    await this.#files.purge(released);
    return part;
  }

  /**
   * Adds a role at the end. The new role and every existing one must have a name, so a part never
   * has two roles that people cannot tell apart; refused with `unnamed_role` otherwise.
   */
  async addRole(partId: string, name: string): Promise<StoredPart> {
    return this.#db.transaction().execute(async (trx) => {
      await this.#lock(trx, partId);
      const roles = (await rolesOf(trx, [partId])).get(partId) ?? [];
      if (name === '' || roles.some((role) => role.name === '')) {
        throw new CatalogRuleError(
          'unnamed_role',
          'A part with more than one colour needs a name for each; name the first colour before adding another',
        );
      }
      await trx
        .insertInto('part_roles')
        .values({ part_id: partId, name, position: roles.length })
        .execute();
      return this.#readOrThrow(trx, partId);
    });
  }

  /** Renames a role; only the single role of a part may have an empty name. */
  async renameRole(partId: string, roleId: string, name: string): Promise<StoredPart> {
    return this.#db.transaction().execute(async (trx) => {
      await this.#lock(trx, partId);
      const roles = (await rolesOf(trx, [partId])).get(partId) ?? [];
      if (!roles.some((role) => role.id === roleId)) {
        throw new CatalogRuleError('not_found', 'No such colour of this part');
      }
      if (name === '' && roles.length > 1) {
        throw new CatalogRuleError(
          'unnamed_role',
          'A part with more than one colour needs a name for each',
        );
      }
      await trx.updateTable('part_roles').set({ name }).where('id', '=', roleId).execute();
      return this.#readOrThrow(trx, partId);
    });
  }

  /**
   * Puts the roles in the given order. `roleIds` must hold every role of the part exactly once;
   * otherwise `role_mismatch`.
   */
  async reorderRoles(partId: string, roleIds: string[]): Promise<StoredPart> {
    return this.#db.transaction().execute(async (trx) => {
      await this.#lock(trx, partId);
      const roles = (await rolesOf(trx, [partId])).get(partId) ?? [];
      const known = new Set(roles.map((role) => role.id));
      if (
        roleIds.length !== roles.length ||
        new Set(roleIds).size !== roleIds.length ||
        !roleIds.every((id) => known.has(id))
      ) {
        throw new CatalogRuleError(
          'role_mismatch',
          'The order must list every colour of the part once',
        );
      }
      await this.#placeRoles(trx, partId, roleIds);
      return this.#readOrThrow(trx, partId);
    });
  }

  /** Removes a role and closes the gap in the positions. The last role stays (`last_role`). */
  async removeRole(partId: string, roleId: string): Promise<StoredPart> {
    return this.#db.transaction().execute(async (trx) => {
      await this.#lock(trx, partId);
      const roles = (await rolesOf(trx, [partId])).get(partId) ?? [];
      if (!roles.some((role) => role.id === roleId)) {
        throw new CatalogRuleError('not_found', 'No such colour of this part');
      }
      if (roles.length === 1) {
        throw new CatalogRuleError('last_role', 'A part keeps at least one colour');
      }
      await this.#refuseRoleInUse(trx, roleId);
      await trx.deleteFrom('part_roles').where('id', '=', roleId).execute();
      await this.#placeRoles(
        trx,
        partId,
        roles.filter((role) => role.id !== roleId).map((role) => role.id),
      );
      return this.#readOrThrow(trx, partId);
    });
  }

  /**
   * Refuses to remove a role that something names (spec 2.1): a plate version's map or an order's
   * rule.
   */
  async #refuseRoleInUse(trx: Transaction<Database>, roleId: string): Promise<void> {
    const plate = await trx
      .selectFrom('plate_version_roles')
      .innerJoin('plate_versions', 'plate_versions.id', 'plate_version_roles.version_id')
      .innerJoin('plates', 'plates.id', 'plate_versions.plate_id')
      .select('plates.name')
      .where('plate_version_roles.role_id', '=', roleId)
      .executeTakeFirst();
    if (plate !== undefined) {
      throw new CatalogRuleError(
        'in_use',
        `Versions of ${plate.name} print this colour; it cannot be removed`,
      );
    }
    const order = await trx
      .selectFrom('order_colour_rules')
      .innerJoin('orders', 'orders.id', 'order_colour_rules.order_id')
      .select('orders.name')
      .where('order_colour_rules.role_id', '=', roleId)
      .executeTakeFirst();
    if (order !== undefined) {
      throw new CatalogRuleError(
        'in_use',
        `The order ${order.name} has a colour rule for this colour; it cannot be removed`,
      );
    }
  }

  /** Gives the roles positions 0, 1, … in the order given, in two steps so no position clashes. */
  async #placeRoles(trx: Transaction<Database>, partId: string, roleIds: string[]): Promise<void> {
    await trx
      .updateTable('part_roles')
      .set({ position: sql<number>`-1 - position` })
      .where('part_id', '=', partId)
      .execute();
    for (const [position, id] of roleIds.entries()) {
      await trx.updateTable('part_roles').set({ position }).where('id', '=', id).execute();
    }
  }

  async #lock(trx: Transaction<Database>, id: string): Promise<{ name: string }> {
    const part = await trx
      .selectFrom('parts')
      .select('name')
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (part === undefined) throw new CatalogRuleError('not_found', 'No such part');
    return part;
  }

  async #read(
    db: Kysely<Database> | Transaction<Database>,
    id: string,
  ): Promise<StoredPart | null> {
    const row = await db.selectFrom('parts').selectAll().where('id', '=', id).executeTakeFirst();
    if (row === undefined) return null;
    const roles = await rolesOf(db, [id]);
    const merged = await mergedNamesOf(db, [id]);
    return toPart(row, roles.get(id) ?? [], merged.get(id) ?? []);
  }

  async #readOrThrow(trx: Transaction<Database>, id: string): Promise<StoredPart> {
    const part = await this.#read(trx, id);
    if (part === null) throw new CatalogRuleError('not_found', 'No such part');
    return part;
  }
}
