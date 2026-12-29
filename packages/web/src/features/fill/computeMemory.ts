export type Compute = 'browser' | 'server';

const KEY = 'pb.fillCompute';

/** Where a person chose to fill beds last in this browser; null when they never did. */
export function storedCompute(): Compute | null {
  try {
    const stored = localStorage.getItem(KEY);
    return stored === 'server' || stored === 'browser' ? stored : null;
  } catch {
    return null;
  }
}

export function storeCompute(compute: Compute): void {
  try {
    localStorage.setItem(KEY, compute);
  } catch {
    // The choice then lasts until the page closes.
  }
}
