/** The search of the decision log: one printer, or all of them. */
export interface DecisionLogSearch {
  printer?: string;
}

export function decisionLogSearch(search: Record<string, unknown>): DecisionLogSearch {
  return typeof search.printer === 'string' && search.printer !== ''
    ? { printer: search.printer }
    : {};
}
