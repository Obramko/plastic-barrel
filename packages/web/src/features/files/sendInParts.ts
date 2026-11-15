import type { paths } from '@plastic-barrel/sdk';
import type { Api } from '../../app/api.ts';

type Session =
  paths['/api/upload-sessions/{id}']['get']['responses'][200]['content']['application/json'];

/** Waits after failures in a row: 1, 2, 4, 8 seconds, then 15. */
const BACKOFF_MS = [1000, 2000, 4000, 8000];
const LONGEST_WAIT_MS = 15_000;
const MAX_FAILURES = 10;
const POLL_MS = 1000;

export type SendAnswer<T> = { result: T } | { error: unknown };

/** Opens the session a file goes through: the gcode uploads' by default, or a project's. */
export type OpenSession = (
  api: Api,
  file: File,
) => Promise<{ data?: { id: string; partBytes: number } | undefined; error?: unknown }>;

const openGcodeSession: OpenSession = (api, file) =>
  api.POST('/api/uploads/sessions', {
    body: { name: file.name, sizeBytes: file.size, source: 'browser' },
  });

/**
 * Sends a file through an upload session: parts in order, each retried from what the server holds
 * after a broken link or a server error, then the finish, then the server's answer once it has read
 * the file. `onProgress` hears how many bytes the server holds after each part. A session's result
 * of the form `{ result }` gives its `result`; any other result is given as it is.
 */
export async function sendInParts<T>(
  api: Api,
  file: File,
  options: {
    onProgress?: (sentBytes: number) => void;
    wait?: (ms: number) => Promise<void>;
    open?: OpenSession;
  } = {},
): Promise<SendAnswer<T>> {
  const wait =
    options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const opened = await (options.open ?? openGcodeSession)(api, file);
  if (opened.data === undefined) return { error: opened.error };
  const { id, partBytes } = opened.data;
  const path = { id };

  let failures = 0;
  let lastError: unknown = null;
  /** Counts a failure and waits; false once there were too many in a row. */
  async function failed(error: unknown): Promise<boolean> {
    lastError = error;
    failures += 1;
    if (failures >= MAX_FAILURES) return false;
    await wait(BACKOFF_MS[failures - 1] ?? LONGEST_WAIT_MS);
    return true;
  }
  /** The session as the server holds it, retried like a part. */
  async function read(): Promise<{ session: Session } | { failure: unknown }> {
    for (;;) {
      try {
        const { data, error, response } = await api.GET('/api/upload-sessions/{id}', {
          params: { path },
        });
        if (data !== undefined) return { session: data };
        if (response.status < 500 || !(await failed(error))) return { failure: error };
      } catch (error) {
        if (!(await failed(error))) return { failure: error };
      }
    }
  }

  let offset = 0;
  while (offset < file.size) {
    let broken: unknown = null;
    try {
      const { data, error, response } = await api.PATCH('/api/upload-sessions/{id}', {
        params: { path, query: { offset } },
        body: file.slice(offset, offset + partBytes) as never,
        bodySerializer: (body: unknown) => body as BodyInit,
        headers: { 'content-type': 'application/octet-stream' },
      });
      if (data !== undefined) {
        offset = data.offsetBytes;
        failures = 0;
        options.onProgress?.(offset);
        continue;
      }
      const code = (error as { code?: unknown } | undefined)?.code;
      // Out of step with the server: read where it is and go on from there.
      if (code === 'wrong_offset' || code === 'part_interrupted') broken = null;
      else if (response.status < 500) return { error };
      else broken = error;
    } catch (error) {
      broken = error;
    }
    if (broken !== null && !(await failed(broken))) return { error: lastError };
    const known = await read();
    if ('failure' in known) return { error: known.failure };
    offset = known.session.offsetBytes;
  }

  const finished = await api.POST('/api/upload-sessions/{id}/finish', { params: { path } });
  if (finished.data === undefined) return { error: finished.error };
  for (;;) {
    await wait(POLL_MS);
    const known = await read();
    if ('failure' in known) return { error: known.failure };
    const { session } = known;
    if (session.state === 'done') {
      const result = session.result as { result?: T } | T;
      return {
        result: options.open === undefined ? (result as { result: T }).result : (result as T),
      };
    }
    if (session.state === 'failed') {
      return { error: { error: session.error?.message, code: session.error?.code ?? undefined } };
    }
  }
}
