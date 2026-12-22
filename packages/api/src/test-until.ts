/**
 * How long `until` waits. A wait ends as soon as its condition holds, so this is only how long a
 * failing test takes to say what it waited for. It stays below the `testTimeout` of this package,
 * so that message is what a person reads and not vitest's own.
 */
const WAIT_MS = 10_000;

/** Waits, in real time, for something a test cannot await, such as news from a simulated printer. */
export async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  waitMs = WAIT_MS,
): Promise<void> {
  const end = performance.now() + waitMs;
  while (!(await check())) {
    if (performance.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
