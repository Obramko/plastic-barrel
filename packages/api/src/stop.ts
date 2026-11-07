import type { FastifyInstance } from 'fastify';

/**
 * How long connections may hold up a stop. The printers are closed after them, and that has to end
 * inside the stop grace of `docker-compose.yml`: a hard kill leaves every printer to be checked.
 */
export const STOP_REQUESTS_MS = 15_000;

/**
 * Closes the app, dropping the connections still open after `limitMs`. `app.close` alone waits for
 * every one of them: a body that goes on arriving, and a keep-alive connection whose answer finished
 * after the stop began, which Node leaves open until its idle timeout.
 */
export async function closeApp(app: FastifyInstance, limitMs = STOP_REQUESTS_MS): Promise<void> {
  const drop = setTimeout(() => app.server.closeAllConnections(), limitMs);
  try {
    await app.close();
  } finally {
    clearTimeout(drop);
  }
}
