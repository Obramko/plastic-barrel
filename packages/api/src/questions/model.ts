import { textModelFor } from '@plastic-barrel/adapter-ai';
import { TextModelError, type TextPrompt, type TokenUse } from '@plastic-barrel/core';
import type { AiConnectionRepository } from '@plastic-barrel/db';
import type { AiKeyWatch, CheckOutcome } from '../ai-key-watch.ts';

export type AiConnectionInUse = NonNullable<
  Awaited<ReturnType<AiConnectionRepository['connectionFor']>>
>;

export interface AskModelDeps {
  keys: Pick<AiKeyWatch, 'recordCheck'>;
  fetchFn: typeof fetch;
  onError: (error: unknown, what: string) => void;
}

/**
 * Works with the model of a connection. How the key fared is recorded as a check would record it, so a
 * rejected one is told of at once.
 */
export async function withModel<T>(
  deps: AskModelDeps,
  connection: AiConnectionInUse,
  work: () => Promise<T>,
): Promise<T> {
  // The person gets the answer even when the key's state cannot be written.
  const record = (outcome: CheckOutcome) =>
    deps.keys
      .recordCheck(connection.id, outcome)
      .catch((error: unknown) => deps.onError(error, 'the state of the AI key'));
  try {
    const done = await work();
    await record({ ok: true });
    return done;
  } catch (error) {
    if (error instanceof TextModelError) await record({ ok: false, failure: error.failure });
    throw error;
  }
}

/** Asks a model for JSON with one request; `effort` and `onUsage` as in `TextModel`. */
export function askModel(
  deps: AskModelDeps,
  connection: AiConnectionInUse,
  prompt: TextPrompt,
  signal: AbortSignal,
  options: { effort?: 'low'; onUsage?: (tokens: TokenUse) => void } = {},
): Promise<string> {
  return withModel(deps, connection, () =>
    textModelFor(connection.config, deps.fetchFn).complete(prompt, {
      json: true,
      signal,
      ...options,
    }),
  );
}
