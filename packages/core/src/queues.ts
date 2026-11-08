/** How a queue spreads the parts of its orders over the plates it asks for (M2c spec 3.4). */
export type PartsOrder = 'balanced_kits' | 'part_by_part';

/** A queue of orders and the printers that serve it (M2c spec 3.4). */
export interface Queue {
  id: string;
  name: string;
  /** 1 is the highest; kept as 1 to n with no gaps. */
  priority: number;
  partsOrder: PartsOrder;
  /** The customer whose queue it is; null for a queue of everyone's work. */
  customerId: string | null;
  /** The printers that serve the queue; an archived printer keeps its place but is left out. */
  printerIds: string[];
}

/** A change to the queues that the rules refuse. */
export class QueueRuleError extends Error {
  readonly code: 'last_queue' | 'same_queue' | 'not_found' | 'order_mismatch';

  constructor(code: QueueRuleError['code'], message: string) {
    super(message);
    this.name = 'QueueRuleError';
    this.code = code;
  }
}
