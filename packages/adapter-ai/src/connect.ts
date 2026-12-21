import type { TextModel } from '@plastic-barrel/core';
import { anthropicModel, anthropicModels } from './anthropic.ts';
import { openAiModel, openAiModels } from './openai-compatible.ts';
import type { AiKind } from './presets.ts';

/** What the farm needs to reach one model. */
export interface AiConnectionConfig {
  kind: AiKind;
  baseUrl: string;
  model: string;
  key: string | null;
}

export function textModelFor(config: AiConnectionConfig, fetchFn: typeof fetch = fetch): TextModel {
  return config.kind === 'anthropic'
    ? anthropicModel(config, fetchFn)
    : openAiModel(config, fetchFn);
}

/** The provider's models; `acceptsImages` is null where the provider does not say. */
export function listModels(
  config: Omit<AiConnectionConfig, 'model'>,
  signal: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<{ id: string; acceptsImages: boolean | null }[]> {
  return config.kind === 'anthropic'
    ? anthropicModels(config, signal, fetchFn)
    : openAiModels(config, signal, fetchFn);
}

/** Asks the model a one-word question. Throws a `TextModelError` like any other request. */
export async function checkConnection(
  config: AiConnectionConfig,
  signal: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<{ ms: number }> {
  const started = performance.now();
  await textModelFor(config, fetchFn).complete(
    { system: 'Answer with one word.', user: 'Say OK.' },
    { json: false, signal },
  );
  return { ms: Math.round(performance.now() - started) };
}
