import {
  FOLDED_FROM,
  FOLDED_TO,
  foldText,
  type QueuePreset,
  type SearchMatch,
  searchWords,
} from '@plastic-barrel/core';
import { type Kysely, type RawBuilder, sql } from 'kysely';
import type { Database } from './database.ts';
import { escapeLike } from './words.ts';

/** What the quick search looks for in the database; printers it takes from the farm's memory. */
export type StoredKind = 'order' | 'product' | 'part' | 'plate' | 'customer';

/** How many hits a kind gives at most; `total` counts them all. */
export const SEARCH_LIMIT = 20;

export interface StoredHit {
  id: string;
  name: string;
  match: SearchMatch;
  /** Archived, or, for an order, done or cancelled. */
  archived: boolean;
  /**
   * The customer of an order or a product, the printer profile of a plate, the names of the parts
   * merged into a part.
   */
  aside: string | null;
}

export interface StoredQueue {
  id: string;
  /** Null for a queue the farm made, which goes by its preset. */
  name: string | null;
  preset: QueuePreset | null;
  owner: { kind: 'location' | 'printer'; id: string; name: string };
}

/** Where each kind is and what stands beside its name. */
const SOURCES: Record<
  StoredKind,
  { from: string; aside: string; archived: string; order: string }
> = {
  order: {
    from: 'orders t left join customers a on a.id = t.customer_id',
    aside: 'a.name',
    archived: "t.state in ('done', 'cancelled')",
    order: 'created_at desc',
  },
  product: {
    from: 'products t left join customers a on a.id = t.customer_id',
    aside: 'a.name',
    archived: 't.archived_at is not null',
    order: 'folded',
  },
  part: {
    from: `parts t left join lateral (select string_agg(name, ', ' order by merged_at desc, name)
      as names from part_merges where part_id = t.id) a on true`,
    aside: 'a.names',
    archived: 't.archived_at is not null',
    order: 'folded',
  },
  plate: {
    from: 'plates t join printer_profiles a on a.id = t.printer_profile_id',
    aside: 'a.name',
    archived: 't.archived_at is not null',
    order: 'folded',
  },
  customer: {
    from: 'customers t',
    aside: 'null::text',
    archived: 't.archived_at is not null',
    order: 'folded',
  },
};

/** The SQL twin of `foldText`. */
const folded = (column: string): RawBuilder<string> =>
  sql`translate(lower(${sql.raw(column)}), ${FOLDED_FROM}, ${FOLDED_TO})`;

const holds = (text: RawBuilder<string>, word: string): RawBuilder<boolean> =>
  sql`${text} like ${`%${escapeLike(word)}%`}`;

/**
 * Finds orders and the catalog by name for the quick search, by the rules of `matchOf` in core. It
 * reads every name of a kind: a farm has thousands of them, which takes a few milliseconds.
 */
export class SearchRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** The best matches of one kind, what is archived or closed after the rest. */
  async find(kind: StoredKind, text: string): Promise<{ total: number; hits: StoredHit[] }> {
    const words = searchWords(text);
    const [first] = words;
    if (first === undefined) return { total: 0, hits: [] };
    const source = SOURCES[kind];
    const inName = (word: string) => holds(sql.ref('folded'), word);
    // A plate is found by what stands beside its name too (quick search spec 2), and a part by the
    // names of the parts merged into it alone (merging parts spec 2).
    const anywhere = (word: string) =>
      kind === 'plate' || kind === 'part'
        ? sql`(${inName(word)} or ${holds(sql.ref('beside'), word)})`
        : inName(word);
    const inside = kind === 'part' ? anywhere : inName;
    const start = `${escapeLike(foldText(text))}%`;
    const wordStart = `(^|[^[:alnum:]])${first.replace(/[^\p{L}\p{N}]/gu, '\\$&')}`;
    // `offset 0` keeps PostgreSQL from folding each name again wherever the outer query reads it.
    const { rows } = await sql<StoredHit & { total: number }>`
      select id, name, aside, archived, (count(*) over ())::int as total,
        case when folded like ${start} then 'start'
          when folded ~ ${wordStart} then 'word'
          else 'inside' end as match
      from (
        select t.id, t.name, ${sql.raw(source.aside)} as aside,
          ${sql.raw(source.archived)} as archived, t.created_at,
          ${folded('t.name')} as folded, ${folded(source.aside)} as beside
        from ${sql.raw(source.from)}
        offset 0
      ) named
      where (${sql.join(words.map(inside), sql` or `)})
        and ${sql.join(words.map(anywhere), sql` and `)}
      order by archived,
        case when folded like ${start} then 0 when folded ~ ${wordStart} then 1 else 2 end,
        ${sql.raw(source.order)}, id
      limit ${SEARCH_LIMIT}`.execute(this.#db);
    return {
      total: rows[0]?.total ?? 0,
      hits: rows.map(({ id, name, match, archived, aside }) => ({
        id,
        name,
        match,
        archived,
        aside,
      })),
    };
  }

  /** Every queue with whose it is; the queues of archived printers are left out. */
  async queues(): Promise<StoredQueue[]> {
    const rows = await this.#db
      .selectFrom('queues')
      .leftJoin('locations', 'locations.id', 'queues.location_id')
      .leftJoin('printers', 'printers.id', 'queues.printer_id')
      .select([
        'queues.id',
        'queues.name',
        'queues.preset',
        'locations.id as location_id',
        'locations.name as location_name',
        'printers.id as printer_id',
        'printers.name as printer_name',
      ])
      .where('printers.archived_at', 'is', null)
      .orderBy('queues.position')
      .execute();
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      preset: row.preset,
      owner:
        row.location_id !== null
          ? { kind: 'location', id: row.location_id, name: row.location_name as string }
          : {
              kind: 'printer',
              id: row.printer_id as string,
              name: row.printer_name as string,
            },
    }));
  }
}
