/** What a question about the farm can be about; each is one text the farm collects. */
export type FarmTopic =
  | 'printers'
  | 'people'
  | 'orders'
  | 'queues'
  | 'spools'
  | 'catalog'
  | 'history';

/** Every topic, with what it holds in words for the model that sorts a question. */
export const FARM_TOPICS: readonly { id: FarmTopic; holds: string }[] = [
  {
    id: 'printers',
    holds:
      'every printer now: what it prints and until when, whether it is free, stopped, broken or waits for a person and why, what filament is loaded and how much is left, what starts next, whether automatic starts are on',
  },
  { id: 'people', holds: 'planned visits, who is at the farm today and tomorrow and until when' },
  {
    id: 'orders',
    holds: 'active orders: what is made, printing and left, its dates, when each will be done',
  },
  {
    id: 'queues',
    holds: 'the print queues and their rows in order, their progress and expected end',
  },
  {
    id: 'spools',
    holds:
      'every filament and spool in stock: material, colour, grams left, totals, which printer holds it',
  },
  {
    id: 'catalog',
    holds:
      'parts, products and plates: what a plate prints, how long it takes and how much filament it needs',
  },
  {
    id: 'history',
    holds:
      'the prints of the last 7 days: printer, start, end, result, rejected parts, who started and who cleared each, totals by day',
  },
];

export function isFarmTopic(value: unknown): value is FarmTopic {
  return FARM_TOPICS.some((topic) => topic.id === value);
}

/** Topics one question may take; more would not fit a small model. */
export const TOPICS_PER_QUESTION = 3;
/** Characters of a person's question. */
export const QUESTION_MAX = 1000;
/** Characters of an answer, and of the general advice next to it. */
export const ANSWER_MAX = 1500;
