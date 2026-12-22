/** How many wrapped errors a line follows. */
const DEPTH = 4;

/**
 * What went wrong, for a log: the error's message and the messages of the errors it wraps, in
 * `cause` or, as grammY does, in `error`. Some code throws the body an API answered with, a plain
 * object; its text and code are read, and nothing else in it is, since it may hold a secret.
 */
export function describeError(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < DEPTH && current !== undefined && current !== null; depth++) {
    if (current instanceof Error) {
      parts.push(current.message);
      current = (current as { error?: unknown }).error ?? current.cause;
    } else {
      parts.push(typeof current === 'object' ? bodyText(current) : String(current));
      break;
    }
  }
  return parts.join(': ');
}

function bodyText(body: { message?: unknown; error?: unknown; code?: unknown }): string {
  // A request the server refused to read names its status in `error` and the reason in `message`.
  const text = [body.message, body.error].find((one) => typeof one === 'string' && one !== '');
  if (text === undefined) return 'an answer without an error text';
  return typeof body.code === 'string' ? `${text} (${body.code})` : String(text);
}
