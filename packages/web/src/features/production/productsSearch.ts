/** What the products screen was opened with: the customer whose line to go to. */
export interface ProductsSearch {
  customer?: string;
}

export function productsSearch({ customer }: Record<string, unknown>): ProductsSearch {
  return typeof customer === 'string' && customer !== '' ? { customer } : {};
}
