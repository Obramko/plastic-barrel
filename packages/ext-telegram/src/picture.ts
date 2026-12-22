/** How long a picture may take to come from the farm. */
const PICTURE_MS = 20_000;

/**
 * Takes a picture of an answer from the farm's server, by its path there. A chat cannot open the
 * farm's own pictures, so the bot takes them with its token, which already has what they need.
 */
export function pictureFrom({ apiUrl, apiToken }: { apiUrl: string; apiToken: string }) {
  return async (path: string): Promise<Uint8Array> => {
    const response = await fetch(`${apiUrl}${path}`, {
      headers: { authorization: `Bearer ${apiToken}` },
      signal: AbortSignal.timeout(PICTURE_MS),
    });
    if (!response.ok) throw new Error(`The farm answered ${response.status} for a picture`);
    return new Uint8Array(await response.arrayBuffer());
  };
}
