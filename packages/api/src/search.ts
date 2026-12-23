import {
  type FarmRuntime,
  madeQuantity,
  matchOf,
  type OrderState,
  orderQuantity,
  otherLayout,
  type QueuePreset,
  SEARCH_MATCHES,
  type SearchMatch,
} from '@plastic-barrel/core';
import {
  type OrderRepository,
  SEARCH_LIMIT,
  type SearchRepository,
  type StoredQueue,
} from '@plastic-barrel/db';
import type { Permission } from './permissions.ts';

/** What the quick search finds, in the order its sections stand (quick search spec 2). */
export const SEARCH_KINDS = [
  'printer',
  'order',
  'product',
  'part',
  'plate',
  'customer',
  'queue',
] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

const NEEDS: Record<SearchKind, Permission> = {
  printer: 'printers.view',
  order: 'orders.view',
  product: 'catalog.view',
  part: 'catalog.view',
  plate: 'catalog.view',
  customer: 'catalog.view',
  queue: 'queues.view',
};

/** The names people see for the queues the farm made, in both languages of the interface. */
const PRESET_NAMES: Record<QueuePreset, readonly string[]> = {
  manual: ['Manual', 'Ручна'],
  day: ['Day', 'День'],
  night: ['Night', 'Ніч'],
  rest: ['The rest', 'Решта'],
};

export interface SearchHit {
  id: string;
  /** Null for a queue the farm made; `preset` says which. */
  name: string | null;
  match: SearchMatch;
  archived: boolean;
  aside: string | null;
  state?: OrderState;
  progress?: { made: number; quantity: number };
  preset?: QueuePreset | null;
  owner?: StoredQueue['owner'];
}

export interface SearchSection {
  kind: SearchKind;
  total: number;
  hits: SearchHit[];
}

export interface SearchDeps {
  farm: Pick<FarmRuntime, 'views'>;
  search: SearchRepository;
  orders: Pick<OrderRepository, 'some'>;
}

const rank = (hit: { match: SearchMatch }) => SEARCH_MATCHES.indexOf(hit.match);

/** Finds things on the farm by name, only those the person's permissions show. */
export async function searchFarm(
  deps: SearchDeps,
  permissions: ReadonlySet<string>,
  text: string,
): Promise<{ query: string; sections: SearchSection[] }> {
  const sections = await sectionsFor(deps, permissions, text);
  if (sections.length > 0) return { query: text, sections };
  // Nothing at all: perhaps the person forgot to switch the keyboard.
  const other = otherLayout(text);
  const second = other === null ? [] : await sectionsFor(deps, permissions, other);
  return second.length > 0
    ? { query: other as string, sections: second }
    : { query: text, sections: [] };
}

async function sectionsFor(
  deps: SearchDeps,
  permissions: ReadonlySet<string>,
  text: string,
): Promise<SearchSection[]> {
  const kinds = SEARCH_KINDS.filter((kind) => permissions.has(NEEDS[kind]));
  const sections = await Promise.all(
    kinds.map(async (kind) => ({ kind, ...(await find(deps, permissions, kind, text)) })),
  );
  return sections.filter((section) => section.total > 0);
}

async function find(
  deps: SearchDeps,
  permissions: ReadonlySet<string>,
  kind: SearchKind,
  text: string,
): Promise<{ total: number; hits: SearchHit[] }> {
  if (kind === 'printer') return findPrinters(deps, text);
  if (kind === 'queue') return findQueues(deps, permissions, text);
  const found = await deps.search.find(kind, text);
  if (kind !== 'order') return found;
  const orders = new Map(
    (await deps.orders.some(found.hits.map((hit) => hit.id))).map((order) => [order.id, order]),
  );
  return {
    total: found.total,
    hits: found.hits.flatMap((hit) => {
      const order = orders.get(hit.id);
      if (order === undefined) return [];
      const progress = { made: madeQuantity(order), quantity: orderQuantity(order) };
      return [{ ...hit, state: order.state, progress }];
    }),
  };
}

function findPrinters(deps: SearchDeps, text: string): { total: number; hits: SearchHit[] } {
  const hits = deps.farm.views().flatMap((view): (SearchHit & { name: string })[] => {
    const match = matchOf(text, view.name);
    return match === null
      ? []
      : [{ id: view.id, name: view.name, match, archived: false, aside: null }];
  });
  hits.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return { total: hits.length, hits: hits.slice(0, SEARCH_LIMIT) };
}

async function findQueues(
  deps: SearchDeps,
  permissions: ReadonlySet<string>,
  text: string,
): Promise<{ total: number; hits: SearchHit[] }> {
  const queues = (await deps.search.queues()).filter(
    // A printer's queues are a tab of its page.
    ({ owner }) => owner.kind === 'location' || permissions.has('printers.view'),
  );
  const hits = queues.flatMap((queue) => {
    const names = queue.name !== null ? [queue.name] : PRESET_NAMES[queue.preset ?? 'manual'];
    const [match] = names
      .map((name) => matchOf(text, name, `${queue.owner.name} queue черга`))
      .filter((found) => found !== null)
      .sort((a, b) => SEARCH_MATCHES.indexOf(a) - SEARCH_MATCHES.indexOf(b));
    if (match === undefined) return [];
    return [{ ...queue, match, archived: false, aside: queue.owner.name }];
  });
  hits.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.owner.kind.localeCompare(b.owner.kind) ||
      a.owner.name.localeCompare(b.owner.name),
  );
  return { total: hits.length, hits: hits.slice(0, SEARCH_LIMIT) };
}
