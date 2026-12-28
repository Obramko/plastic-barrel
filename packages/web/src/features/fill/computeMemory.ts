export type Compute = 'browser' | 'server';

const KEY = 'pb.fillCompute';

/** Where this browser filled beds last; in itself where storage is off. */
export function storedCompute(): Compute {
  try {
    return localStorage.getItem(KEY) === 'server' ? 'server' : 'browser';
  } catch {
    return 'browser';
  }
}

export function storeCompute(compute: Compute): void {
  try {
    localStorage.setItem(KEY, compute);
  } catch {
    // The choice then lasts until the page closes.
  }
}
