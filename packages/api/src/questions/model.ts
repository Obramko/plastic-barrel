import { textModelFor } from '@plastic-barrel/adapter-ai';
import { TextModelError, type TextPrompt } from '@plastic-barrel/core';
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
 * Asks a model for JSON: the only place a person's words reach a provider from. How the key fared is
 * recorded as a check would record it, so a rejected one is told of at once.
 */
export async function askModel(
  deps: AskModelDeps,
  connection: AiConnectionInUse,
  prompt: TextPrompt,
  signal: AbortSignal,
  onUsage?: (tokens: { input: number; output: number }) => void,
): Promise<string> {
  // The person gets the answer even when the key's state cannot be written.
  const record = (outcome: CheckOutcome) =>
    deps.keys
      .recordCheck(connection.id, outcome)
      .catch((error: unknown) => deps.onError(error, 'the state of the AI key'));
  try {
    const model = textModelFor(connection.config, deps.fetchFn);
    const text = await model.complete(prompt, {
      json: true,
      signal,
      ...(onUsage === undefined ? {} : { onUsage }),
    });
    await record({ ok: true });
    return text;
  } catch (error) {
    if (error instanceof TextModelError) await record({ ok: false, failure: error.failure });
    throw error;
  }
}
