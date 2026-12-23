import { useLingui } from '@lingui/react/macro';
import type { Part } from './queries.ts';

export interface PartText {
  name: string;
  /** What of the farm it covers, in a few words. */
  about: string;
  /** Its name inside a sentence. */
  inline: string;
}

/** What each part of the farm is called where a person chooses what an AI client sees. */
export function usePartTexts(): Record<Part, PartText> {
  const { t } = useLingui();
  return {
    printers: {
      name: t`Printers`,
      about: t`their state, what they print, when they finish and why they stopped`,
      inline: t`printers`,
    },
    production: {
      name: t`Queues and print history`,
      about: t`what is queued, and the prints of the last 7 days`,
      inline: t`queues and prints`,
    },
    orders: {
      name: t`Orders`,
      about: t`what is ordered, how much is made, the deadline and the forecast`,
      inline: t`orders`,
    },
    customers: {
      name: t`Customers`,
      about: t`whose order it is`,
      inline: t`customers`,
    },
    people: {
      name: t`People of the farm`,
      about: t`logins, and who is there when`,
      inline: t`people`,
    },
    stock: {
      name: t`Spools and catalog`,
      about: t`filament left, parts, products and plates`,
      inline: t`spools and catalog`,
    },
  };
}
