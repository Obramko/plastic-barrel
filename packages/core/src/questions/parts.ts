import type { FarmTopic } from './topics.ts';

/**
 * What a person lets an AI client of theirs see, each part one tick (MCP design, "What a client can
 * see"). A part left out is left out of every text, also of the texts of the other parts.
 */
export type AccessPart = 'printers' | 'production' | 'orders' | 'customers' | 'people' | 'stock';

/** The topics each part opens. Customers are a detail of the orders. */
export const PART_TOPICS: Record<AccessPart, readonly FarmTopic[]> = {
  printers: ['printers'],
  production: ['queues', 'history'],
  orders: ['orders'],
  customers: ['orders'],
  people: ['people'],
  stock: ['spools', 'catalog'],
};

/** Every part, in the order the page that asks lists them. */
export const ACCESS_PARTS = Object.keys(PART_TOPICS) as readonly AccessPart[];

/** The parts to offer a person who may ask about these topics. */
export function offeredParts(topics: readonly FarmTopic[]): AccessPart[] {
  return ACCESS_PARTS.filter((part) => PART_TOPICS[part].some((topic) => topics.includes(topic)));
}

/** The chosen parts that are still offered; customers fall with the orders. */
export function shownParts(
  chosen: readonly string[],
  offered: readonly AccessPart[],
): AccessPart[] {
  const shown = offered.filter((part) => chosen.includes(part));
  return shown.includes('orders') ? shown : shown.filter((part) => part !== 'customers');
}
