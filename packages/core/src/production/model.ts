import type { ColourRule } from './colour-rules.ts';

/**
 * The catalog of M2a (M2a spec, section 2). The code says "production" because `catalog` already
 * names the printer catalog (ADR 0012).
 */

/** Someone the farm makes products for (spec 2.3). */
export interface Customer {
  id: string;
  name: string;
  archived: boolean;
}

/**
 * A colour of a part. The UI says "colour of the part"; the code calls it a role (spec 2.1). A part
 * with a single role leaves it unnamed.
 */
export interface PartRole {
  id: string;
  name: string;
  /** The order within the part, from 0. */
  position: number;
}

/** A printable piece with at least one role, ordered by position (spec 2.1). */
export interface Part {
  id: string;
  name: string;
  archived: boolean;
  /** The part's picture, a stored file's SHA-256; null for none. */
  imageId: string | null;
  roles: PartRole[];
}

/**
 * Extra parts printed on top of an order's need (spec 2.2): a percentage of its parts rounded up, or
 * a fixed count for the whole order. Null for none.
 */
export type Margin = { kind: 'percent' | 'count'; value: number } | null;

/** A line of a product: a part, how many go in one kit, and the margin printed on top (spec 2.2). */
export interface BomLine {
  partId: string;
  quantity: number;
  margin: Margin;
}

/** A kit of parts; a part appears once per product (spec 2.2). */
export interface Product {
  id: string;
  name: string;
  customerId: string | null;
  archived: boolean;
  lines: BomLine[];
}

/**
 * A farm-wide colour name such as "black with glitter", with an optional hex value for display and
 * the Spoolman filaments of that colour (spec 2.4). A filament belongs to at most one.
 */
export interface NamedColour {
  id: string;
  name: string;
  /** `#rrggbb`; null for none. */
  hex: string | null;
  /** Other words that mean exactly this colour, such as translations; trimmed, without repeats. */
  otherNames: string[];
  filamentIds: string[];
}

/**
 * A slicer's filament preset as the gcode names it, for one printer profile, with the material the
 * file states and the Spoolman filaments a person linked to it (spec 2.4, plan R30).
 */
export interface FilamentProfile {
  id: string;
  name: string;
  printerProfileId: string;
  material: string;
  filamentIds: string[];
}

export type OrderState = 'active' | 'paused' | 'done' | 'cancelled';

/** What an order asks for: kits of a product, or a number of one part (spec 2.6). */
export type OrderTarget =
  | { kind: 'product'; productId: string; kits: number }
  | { kind: 'part'; partId: string; count: number };

/**
 * A part of an order's target with its margin override and its colour rules, one per role with a
 * rule (spec 2.6). `margin` null means the product's BOM margin; for a part order, none.
 */
export interface OrderPart {
  partId: string;
  margin: Margin;
  rules: ColourRule[];
}

/** A date of an order before its last one, with the kits or parts due by it (order dates spec). */
export interface EarlierDate {
  deadline: Date;
  quantity: number;
}

/** An order (spec 2.6). Its quantity is one number, never split by colour. */
export interface Order {
  id: string;
  name: string;
  /** When all of it is due; null for no deadline. */
  deadline: Date | null;
  /**
   * The dates by which a share of it is due earlier, in time order; what they leave of the quantity
   * is due by `deadline`. Absent counts as none.
   */
  earlier?: readonly EarlierDate[];
  customerId: string | null;
  target: OrderTarget;
  state: OrderState;
  /** When the pause it is in began; null or missing when it is not paused. */
  pausedAt?: Date | null;
  parts: OrderPart[];
  /**
   * Good parts the order has made, by part id (scheduler rethink spec 9.2): what was frozen from its
   * batches when they were removed (16.2), adjusted by a person's corrections, plus what the complete
   * runs printed for it made less their rejects. A part with no entry has none.
   */
  made: Record<string, number>;
  /** Parts its runs that have not ended will make, by part id; absent counts as none. */
  printing?: Record<string, number>;
  createdAt: Date;
}

/** The kits or parts an order asks for. */
export function orderQuantity(order: Pick<Order, 'target'>): number {
  return order.target.kind === 'product' ? order.target.kits : order.target.count;
}
