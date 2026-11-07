import { bomQuantities, type NameProduct } from '@plastic-barrel/core';

/** A part the file prints: a known one, or a new one named on the form. */
export interface FilePart {
  /** `p:id` for a known part, `g:group` for a new one, stable while its name is typed. */
  key: string;
  name: string;
  count: number;
  partId: string | null;
}

export interface Product {
  id: string;
  name: string;
  lines: ReadonlyArray<{ partId: string; quantity: number }>;
}

/** One product of the form; its name decides whether it is an existing one or a new one. */
export interface ProductCard {
  key: string;
  name: string;
}

export interface ProductDraft {
  cards: ProductCard[];
  /** Which card takes each part that is not on the card's product yet, by part key. */
  placed: Record<string, string>;
  /** Quantities a person set, by part key; the others come from the file's counts. */
  quantities: Record<string, number>;
  nextCard: number;
}

export interface CardRow extends FilePart {
  quantity: number;
  /** The part is on the product already, so the file does not change it. */
  onProduct: boolean;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function productOf(card: ProductCard, products: readonly Product[]): Product | undefined {
  return products.find((product) => same(product.name, card.name));
}

const onProduct = (part: FilePart, product: Product | undefined) =>
  product?.lines.some((line) => line.partId === part.partId) === true;

function addCard(draft: ProductDraft, name: string): [ProductDraft, string] {
  const key = `card-${draft.nextCard}`;
  return [{ ...draft, cards: [...draft.cards, { key, name }], nextCard: draft.nextCard + 1 }, key];
}

/** The products of the known parts, each covering as many as it can; one empty card without any. */
export function initialProducts(
  parts: readonly FilePart[],
  products: readonly Product[],
): ProductDraft {
  let draft: ProductDraft = { cards: [], placed: {}, quantities: {}, nextCard: 1 };
  const covered = (part: FilePart) =>
    draft.cards.some((card) => onProduct(part, productOf(card, products)));
  for (const part of parts) {
    if (part.partId === null || covered(part)) continue;
    const reach = (product: Product) => parts.filter((p) => onProduct(p, product)).length;
    const best = products
      .filter((product) => onProduct(part, product))
      .toSorted((a, b) => reach(b) - reach(a))[0];
    if (best !== undefined) [draft] = addCard(draft, best.name);
  }
  if (draft.cards.length === 0) [draft] = addCard(draft, '');
  return draft;
}

/** The parts of a card, the ones its product has first in file order. */
export function cardRows(
  draft: ProductDraft,
  card: ProductCard | undefined,
  parts: readonly FilePart[],
  products: readonly Product[],
): CardRow[] {
  if (card === undefined) return [];
  const product = productOf(card, products);
  const shown = parts.filter(
    (part) => onProduct(part, product) || draft.placed[part.key] === card.key,
  );
  const fromFile = bomQuantities(shown.map((part) => part.count));
  return shown.map((part, i) => {
    const line = product?.lines.find((entry) => entry.partId === part.partId);
    const counted = product === undefined ? (fromFile[i] ?? 1) : 1;
    return {
      ...part,
      quantity: line?.quantity ?? draft.quantities[part.key] ?? counted,
      onProduct: line !== undefined,
    };
  });
}

/** The parts no card holds. */
export function loose(
  draft: ProductDraft,
  parts: readonly FilePart[],
  products: readonly Product[],
): FilePart[] {
  return parts.filter(
    (part) =>
      draft.placed[part.key] === undefined &&
      !draft.cards.some((card) => onProduct(part, productOf(card, products))),
  );
}

/**
 * Names a card. An empty card takes the loose parts with its first name, unless the person may not
 * change products (`takesParts`); a cleared one lets go.
 */
export function renameCard(
  draft: ProductDraft,
  key: string,
  name: string,
  parts: readonly FilePart[],
  products: readonly Product[],
  takesParts = true,
): ProductDraft {
  const before = draft.cards.find((card) => card.key === key);
  const cards = draft.cards.map((card) => (card.key === key ? { ...card, name } : card));
  const named: ProductDraft = { ...draft, cards };
  if (name.trim() === '') {
    const placed = Object.fromEntries(
      Object.entries(draft.placed).filter(([, cardKey]) => cardKey !== key),
    );
    return { ...named, placed };
  }
  if (before?.name.trim() !== '' || !takesParts) return named;
  const placed = { ...draft.placed };
  for (const part of loose(named, parts, products)) placed[part.key] = key;
  return { ...named, placed };
}

export function setQuantity(draft: ProductDraft, partKey: string, quantity: number): ProductDraft {
  return { ...draft, quantities: { ...draft.quantities, [partKey]: quantity } };
}

/** Moves a part to a card, to a new card named after it, or, with null, out of every card. */
export function movePart(
  draft: ProductDraft,
  partKey: string,
  target: string | 'new' | null,
  parts: readonly FilePart[],
): ProductDraft {
  const { [partKey]: _moved, ...placed } = draft.placed;
  let next: ProductDraft = { ...draft, placed };
  if (target === 'new') {
    const name = parts.find((part) => part.key === partKey)?.name ?? '';
    const [added, key] = addCard(next, name);
    next = { ...added, placed: { ...added.placed, [partKey]: key } };
  } else if (target !== null) {
    next = { ...next, placed: { ...next.placed, [partKey]: target } };
  }
  return withoutHollow(next, draft);
}

/** Drops a card a move left with nothing, unless it is the only one. */
function withoutHollow(next: ProductDraft, before: ProductDraft): ProductDraft {
  const held = new Set(Object.values(next.placed));
  const hollow = Object.values(before.placed).filter((key) => !held.has(key));
  const cards = next.cards.filter((card) => !hollow.includes(card.key));
  return { ...next, cards: cards.length === 0 ? next.cards.slice(0, 1) : cards };
}

/** The parts a person may move: those no card's product has yet. */
function movable(
  draft: ProductDraft,
  parts: readonly FilePart[],
  products: readonly Product[],
): FilePart[] {
  return parts.filter(
    (part) => !draft.cards.some((card) => onProduct(part, productOf(card, products))),
  );
}

/** Each movable part in a card of its own, named after it. */
export function eachOwn(
  draft: ProductDraft,
  parts: readonly FilePart[],
  products: readonly Product[],
): ProductDraft {
  const free = movable(draft, parts, products);
  const held = new Set(free.flatMap((part) => draft.placed[part.key] ?? []));
  let next: ProductDraft = {
    ...draft,
    cards: draft.cards.filter((card) => !held.has(card.key) && card.name.trim() !== ''),
    placed: {},
  };
  for (const part of free) {
    const [added, key] = addCard(next, part.name);
    next = { ...added, placed: { ...added.placed, [part.key]: key } };
  }
  return next;
}

/** Every movable part in the first card that holds one, or a new card. */
export function allInOne(
  draft: ProductDraft,
  parts: readonly FilePart[],
  products: readonly Product[],
): ProductDraft {
  const free = movable(draft, parts, products);
  const first = free.flatMap((part) => draft.placed[part.key] ?? [])[0];
  const held = new Set(Object.values(draft.placed));
  const keep = first ?? draft.cards[0]?.key;
  const cards = draft.cards.filter((card) => card.key === keep || !held.has(card.key));
  const placed = Object.fromEntries(free.map((part) => [part.key, keep ?? '']));
  return { ...draft, cards, placed };
}

/** What the confirmation sends: new products, and lines the existing ones lack. */
export function confirmProducts(
  draft: ProductDraft,
  parts: readonly FilePart[],
  products: readonly Product[],
) {
  return draft.cards.flatMap((card) => {
    const name = card.name.trim();
    if (name === '') return [];
    const product = productOf(card, products);
    const lines = cardRows(draft, card, parts, products)
      .filter((row) => !row.onProduct)
      .map((row) => ({
        part: row.partId === null ? { newPart: row.name.trim() } : { id: row.partId },
        quantity: row.quantity,
      }));
    if (lines.length === 0) return [];
    return [{ product: product === undefined ? { name } : { id: product.id }, lines }];
  });
}

/** The products as the name proposals read them, an existing one with its whole BOM. */
export function nameProducts(
  draft: ProductDraft,
  parts: readonly FilePart[],
  products: readonly Product[],
  partNames: ReadonlyMap<string, string>,
): NameProduct[] {
  return draft.cards.flatMap((card) => {
    const name = card.name.trim();
    if (name === '') return [];
    const product = productOf(card, products);
    const rows = cardRows(draft, card, parts, products).filter((row) => !row.onProduct);
    const bom = (product?.lines ?? []).map((line) => ({
      name: partNames.get(line.partId) ?? '',
      quantity: line.quantity,
    }));
    return [
      { name, lines: [...bom, ...rows.map((row) => ({ name: row.name, quantity: row.quantity }))] },
    ];
  });
}
