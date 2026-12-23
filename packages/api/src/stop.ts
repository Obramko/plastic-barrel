import type { FastifyInstance } from 'fastify';

/**
 * How long connections may hold up a stop. The printers are closed after them, and that has to end
 * inside the stop grace of `docker-compose.yml`: a hard kill leaves every printer to be checked.
 */
export const STOP_REQUESTS_MS = 15_000;

/**
 * Makes a stop close each connection once its last answer is out. Node closes the connections that
 * are idle when the stop begins; one that was still being answered then would stay open until its
 * idle timeout, 72 seconds, and hold up the stop for as long.
 */
export function closeAnsweredConnections(app: FastifyInstance): void {
  let stopping = false;
  app.addHook('preClose', async () => {
    stopping = true;
  });
  app.addHook('onResponse', async () => {
    if (stopping) app.server.closeIdleConnections();
  });
}

/**
 * Closes the app, dropping the connections still open after `limitMs`. `app.close` alone waits for
 * every one of them, such as one whose body goes on arriving.
 */
export async function closeApp(app: FastifyInstance, limitMs = STOP_REQUESTS_MS): Promise<void> {
  const drop = setTimeout(() => app.server.closeAllConnections(), limitMs);
  try {
    await app.close();
  } finally {
    clearTimeout(drop);
  }
}

/**
 * Runs the steps of a stop one after another. A step that fails goes to `onError` and the next one
 * runs anyway: a printer that would not close must not keep the database from recording the stop.
 */
export async function stopInOrder(
  steps: Array<[name: string, run: () => Promise<void>]>,
  onError: (step: string, error: unknown) => void,
): Promise<void> {
  for (const [name, run] of steps) {
    try {
      await run();
    } catch (error) {
      onError(name, error);
    }
  }
}
