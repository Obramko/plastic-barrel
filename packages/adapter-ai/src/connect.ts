import { type TextModel, TextModelError, type ToolModel } from '@plastic-barrel/core';
import { anthropicModel, anthropicModels, anthropicToolModel } from './anthropic.ts';
import { openAiModel, openAiModels, openAiToolModel } from './openai-compatible.ts';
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

export function toolModelFor(config: AiConnectionConfig, fetchFn: typeof fetch = fetch): ToolModel {
  return config.kind === 'anthropic'
    ? anthropicToolModel(config, fetchFn)
    : openAiToolModel(config, fetchFn);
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

/** Asks the model to call a harmless tool. Throws a `TextModelError`, also when it only talks. */
export async function checkTools(
  config: AiConnectionConfig,
  signal: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<{ ms: number }> {
  const started = performance.now();
  const ready = {
    name: 'ready',
    description: 'Says that you can call tools. It changes nothing.',
    input: { type: 'object', properties: {}, required: [] },
  };
  const { calls } = await toolModelFor(config, fetchFn)
    .start({
      system: 'You work only by calling tools.',
      user: 'Call the tool `ready` now.',
      tools: [ready],
    })
    .next([], { signal });
  if (!calls.some(({ name }) => name === ready.name)) {
    throw new TextModelError('bad_answer', 'The AI did not call the tool it was asked to call.');
  }
  return { ms: Math.round(performance.now() - started) };
}
