import { type Kysely, sql } from 'kysely';
import type { ColumnModel, ForeignKey, SchemaModel, TableModel } from './render.ts';

const ON_DELETE: Record<string, string> = {
  a: 'NO ACTION',
  r: 'RESTRICT',
  c: 'CASCADE',
  n: 'SET NULL',
  d: 'SET DEFAULT',
};

/** Reads tables, columns, comments and constraints of the `public` schema, in a stable order. */
export async function introspect(db: Kysely<unknown>): Promise<SchemaModel> {
  const tables = await sql<{ oid: number; name: string; description: string | null }>`
    select c.oid::int as oid, c.relname as name, obj_description(c.oid, 'pg_class') as description
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname not like 'kysely_%'
    order by c.relname`.execute(db);

  const result: TableModel[] = [];
  for (const table of tables.rows) {
    const columns = await sql<{
      num: number;
      name: string;
      type: string;
      nullable: boolean;
      default: string | null;
      description: string | null;
    }>`
      select a.attnum::int as num, a.attname as name, format_type(a.atttypid, a.atttypmod) as type,
        not a.attnotnull as nullable, pg_get_expr(d.adbin, d.adrelid) as default,
        col_description(a.attrelid, a.attnum) as description
      from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = ${table.oid} and a.attnum > 0 and not a.attisdropped
      order by a.attnum`.execute(db);
    const names = new Map(columns.rows.map((column) => [column.num, column.name]));

    const constraints = await sql<{
      type: string;
      definition: string;
      keys: number[];
      ref_table: string | null;
      ref_keys: number[] | null;
      on_delete: string;
    }>`
      select con.contype as type, pg_get_constraintdef(con.oid) as definition, con.conkey::int[] as keys,
        ref.relname as ref_table, con.confkey::int[] as ref_keys, con.confdeltype as on_delete
      from pg_constraint con left join pg_class ref on ref.oid = con.confrelid
      where con.conrelid = ${table.oid}
      order by con.contype, pg_get_constraintdef(con.oid)`.execute(db);

    const foreignKeys: ForeignKey[] = [];
    const uniques: string[][] = [];
    const checks: string[] = [];
    let primaryKey: string[] = [];
    for (const constraint of constraints.rows) {
      const keyNames = constraint.keys.map((key) => names.get(key) ?? String(key));
      if (constraint.type === 'p') primaryKey = keyNames;
      else if (constraint.type === 'u') uniques.push(keyNames);
      else if (constraint.type === 'c') checks.push(constraint.definition);
      else if (constraint.type === 'f' && constraint.ref_table !== null) {
        const refColumns = await sql<{ name: string }>`
          select a.attname as name from pg_attribute a join pg_class c on c.oid = a.attrelid
          where c.relname = ${constraint.ref_table} and a.attnum = any(${constraint.ref_keys ?? []}::int[])
          order by a.attnum`.execute(db);
        foreignKeys.push({
          columns: keyNames,
          table: constraint.ref_table,
          refColumns: refColumns.rows.map((row) => row.name),
          onDelete: ON_DELETE[constraint.on_delete] ?? constraint.on_delete,
        });
      }
    }
    result.push({
      name: table.name,
      description: table.description,
      columns: columns.rows.map(
        (column): ColumnModel => ({
          name: column.name,
          type: column.type,
          nullable: column.nullable,
          default: column.default,
          description: column.description,
        }),
      ),
      primaryKey,
      foreignKeys,
      uniques,
      checks,
    });
  }
  return { tables: result };
}
