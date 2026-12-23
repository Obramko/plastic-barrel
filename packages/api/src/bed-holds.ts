import type { BedLook, FarmHooks, PrinterView } from '@plastic-barrel/core';

const REASON = 'bed_not_empty';

type Picture = NonNullable<BedLook['picture']>;

/**
 * The starts held because the camera saw something on the bed (empty bed check spec, "A held
 * start"): the picture each rests on, until the check is confirmed, and the printers whose bed a
 * person has answered for since, until something prints there. Kept in memory: after a restart of
 * the server the farm asks once more at most.
 */
export class BedHolds {
  /** `checked` once the printer's view carried the check; until then its absence means nothing. */
  readonly #held = new Map<string, { picture: Picture | null; checked: boolean }>();
  readonly #answered = new Set<string>();

  constructor(hooks: Pick<FarmHooks, 'printerUpdated' | 'printerRemoved'>) {
    hooks.printerUpdated.tapPromise('bed-holds', async (view) => this.#follow(view));
    hooks.printerRemoved.tapPromise('bed-holds', async ({ id }) => {
      this.#held.delete(id);
      this.#answered.delete(id);
    });
  }

  #follow({ id, needsCheck, state }: PrinterView): void {
    if (needsCheck?.reason === REASON) {
      this.#held.set(id, { picture: this.picture(id), checked: true });
      return;
    }
    if (this.#held.get(id)?.checked === true) {
      this.#held.delete(id);
      if (needsCheck === null) this.#answered.add(id);
    }
    if (state === 'printing') this.#answered.delete(id);
  }

  /** Keeps the picture a start is held for; call it before the check is set, which tells the chats. */
  hold(printerId: string, picture: BedLook['picture']): void {
    this.#answered.delete(printerId);
    this.#held.set(printerId, { picture: picture ?? null, checked: false });
  }

  /** Whether a person said the bed is empty since the last print, so nobody looks at it again. */
  answered(printerId: string): boolean {
    return this.#answered.has(printerId);
  }

  /** The picture the printer's start is held for; null without one. */
  picture(printerId: string): Picture | null {
    return this.#held.get(printerId)?.picture ?? null;
  }
}
