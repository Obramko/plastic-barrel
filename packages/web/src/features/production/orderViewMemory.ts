/** How the page of an order with several dates shows them. */
export type OrderDatesShown = 'short' | 'dates';

const KEY = 'pb.orderView';

/** The view this browser chose last, for all orders; in short where storage is off. */
export function storedOrderView(): OrderDatesShown {
  try {
    return localStorage.getItem(KEY) === 'dates' ? 'dates' : 'short';
  } catch {
    return 'short';
  }
}

export function storeOrderView(view: OrderDatesShown): void {
  try {
    localStorage.setItem(KEY, view);
  } catch {
    // The choice then lasts until the page closes.
  }
}
