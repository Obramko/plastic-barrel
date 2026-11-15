/** What the condition page was opened with: the printer whose panel opens first on a computer. */
export interface ConditionSearch {
  printer?: string;
}

export function conditionSearch(search: Record<string, unknown>): ConditionSearch {
  const printer = search.printer;
  return typeof printer === 'string' && printer !== '' ? { printer } : {};
}
