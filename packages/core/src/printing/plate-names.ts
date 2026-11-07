/** What one print gives of a part, as a plate name shows it. */
export interface NamePart {
  name: string;
  count: number;
}

/** A product of the plate, with the parts it takes per product. */
export interface NameProduct {
  name: string;
  lines: Array<{ name: string; quantity: number }>;
}

export type PlateNameKind = 'kit' | 'product_parts' | 'products' | 'parts';

export interface PlateNameProposal {
  kind: PlateNameKind;
  name: string;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** One product's quantities from what a file holds of each part: 8 and 16 give 1 and 2. */
export function bomQuantities(counts: number[]): number[] {
  const divisor = counts.reduce(gcd, 0) || 1;
  return counts.map((count) => count / divisor);
}

/** How many whole products the parts give, or null when a line is missing or does not divide. */
function wholeProducts(product: NameProduct, parts: NamePart[]): number | null {
  const counts = product.lines.map((line) => {
    const part = parts.find((candidate) => same(candidate.name, line.name));
    return part === undefined ? 0 : part.count / line.quantity;
  });
  const first = counts[0];
  if (first === undefined || !Number.isInteger(first) || first === 0) return null;
  return counts.every((count) => count === first) ? first : null;
}

const counted = ({ name, count }: NamePart) => `${name} x${count}`;

/** The parts in file order, with each whole product in place of its parts. */
function byProducts(parts: NamePart[], products: NameProduct[]): string {
  const taken = new Set<string>();
  const shown: string[] = [];
  for (const part of parts) {
    if (taken.has(part.name)) continue;
    const product = products.find(
      (candidate) =>
        wholeProducts(candidate, parts) !== null &&
        candidate.lines.some((line) => same(line.name, part.name)),
    );
    if (product === undefined) {
      shown.push(counted(part));
      continue;
    }
    shown.push(`${product.name} x${wholeProducts(product, parts)}`);
    for (const line of product.lines) {
      const covered = parts.find((candidate) => same(candidate.name, line.name));
      if (covered !== undefined) taken.add(covered.name);
    }
  }
  return shown.join(', ');
}

/**
 * The names a plate may take from what it gives (F86, decision 10), best first: the product's kit
 * when the counts give whole products, the product and its parts, the products of a file that makes
 * several, the parts alone. `kit` is the word for a whole set of parts in the reader's language.
 */
export function plateNameProposals(
  parts: NamePart[],
  products: NameProduct[],
  kit: string,
): PlateNameProposal[] {
  if (parts.length === 0) return [];
  const listed = parts.map(counted).join(', ');
  const proposals: PlateNameProposal[] = [];
  const only = products.length === 1 ? products[0] : undefined;
  if (only !== undefined) {
    const whole = wholeProducts(only, parts);
    if (whole !== null && only.lines.length > 1) {
      proposals.push({ kind: 'kit', name: `${only.name} – ${kit} x${whole}` });
    }
    if (!(parts.length === 1 && same(parts[0]?.name ?? '', only.name))) {
      proposals.push({ kind: 'product_parts', name: `${only.name} – ${listed}` });
    }
  } else if (products.length > 1) {
    const shown = byProducts(parts, products);
    if (shown !== listed) proposals.push({ kind: 'products', name: shown });
  }
  proposals.push({ kind: 'parts', name: listed });
  return proposals;
}

/** A name with the printer details after it; a detail the name or an earlier one holds is left out. */
export function plateNameDetails(name: string, details: string[]): string {
  const kept: string[] = [];
  for (const detail of details) {
    const text = [name, ...kept].join(' ').toLowerCase();
    if (detail !== '' && !text.includes(detail.toLowerCase())) kept.push(detail);
  }
  return kept.length === 0 ? name : `${name} – ${kept.join(', ')}`;
}
