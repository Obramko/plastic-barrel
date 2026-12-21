import { TextModelError, type TextModelFailure } from '@plastic-barrel/core';

/** What an HTTP status from a provider means for the person. */
export function failureForStatus(status: number): TextModelFailure {
  if (status === 429 || status === 529) return 'rate_limited';
  if (status === 401 || status === 403) return 'key_rejected';
  if (status >= 500) return 'unreachable';
  return 'refused';
}

/** The key never leaves the farm, not even in an error message. */
export function withoutKey(text: string, key: string | null): string {
  return key === null || key === '' ? text : text.split(key).join('***');
}

/** A failure of the request itself: an abort is the time limit, anything else an unreachable provider. */
export function requestFailure(
  error: unknown,
  signal: AbortSignal,
  key: string | null,
): TextModelError {
  if (error instanceof TextModelError) return error;
  if (signal.aborted) return new TextModelError('timeout', 'The AI did not answer in time.');
  const message = error instanceof Error ? error.message : String(error);
  return new TextModelError('unreachable', withoutKey(`Could not reach the AI: ${message}`, key));
}
