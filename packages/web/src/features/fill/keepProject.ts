import { type Api, errorMessage } from '../../app/api.ts';

/** A larger file goes in parts (upload sessions design). */
const ONE_REQUEST_BYTES = 8 * 1024 * 1024;

/**
 * Gives the farm the project of these beds, in the order of its plates, for the pages of their
 * plates. Answers why the farm did not take it, `''` when it did not say; null when it did.
 */
export async function keepProject(
  api: Api,
  beds: readonly string[],
  file: File,
): Promise<string | null> {
  try {
    let error: unknown;
    if (file.size > ONE_REQUEST_BYTES) {
      const { sendInParts } = await import('../files/sendInParts.ts');
      const answer = await sendInParts<unknown>(api, file, {
        open: (client) =>
          client.POST('/api/plates/fill/project/sessions', {
            body: { name: file.name, sizeBytes: file.size, beds: [...beds] },
          }),
      });
      if (!('error' in answer)) return null;
      error = answer.error;
    } else {
      const { data, error: refused } = await api.PUT('/api/plates/fill/project', {
        params: { query: { beds: beds.join(',') } },
        body: file as never,
        bodySerializer: (body: unknown) => body as BodyInit,
        headers: { 'content-type': 'application/octet-stream' },
      });
      if (data !== undefined) return null;
      error = refused;
    }
    return errorMessage(error) ?? '';
  } catch {
    return '';
  }
}
