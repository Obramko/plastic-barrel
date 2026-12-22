import Anthropic from '@anthropic-ai/sdk';
import { type TextModel, TextModelError, type TextPrompt } from '@plastic-barrel/core';
import { failureForStatus, requestFailure, withoutKey } from './failures.ts';

export interface AnthropicConfig {
  baseUrl: string;
  model: string;
  key: string | null;
}

/** The farm never retries on its own (colour suggestions spec, "Limits"). */
function client(config: Omit<AnthropicConfig, 'model'>, fetchFn: typeof fetch): Anthropic {
  return new Anthropic({
    apiKey: config.key ?? '',
    baseURL: config.baseUrl,
    maxRetries: 0,
    fetch: fetchFn,
  });
}

function failure(error: unknown, signal: AbortSignal, key: string | null): TextModelError {
  if (error instanceof Anthropic.APIUserAbortError || signal.aborted) {
    return new TextModelError('timeout', 'The AI did not answer in time.');
  }
  if (error instanceof Anthropic.APIError && typeof error.status === 'number') {
    return new TextModelError(
      failureForStatus(error.status),
      withoutKey(`The AI answered ${error.status}: ${error.message}`, key),
    );
  }
  return requestFailure(error, signal, key);
}

/** The request as plain text, or its pictures and then the text, the order Claude reads best. */
function userContent({ user, images = [] }: TextPrompt): Anthropic.MessageParam['content'] {
  if (images.length === 0) return user;
  return [
    ...images.map(({ type, data }) => ({
      type: 'image' as const,
      source: {
        type: 'base64' as const,
        media_type: type,
        data: Buffer.from(data).toString('base64'),
      },
    })),
    { type: 'text', text: user },
  ];
}

/**
 * A Claude model through the Messages API. JSON is asked for in the prompt: the farm sends no
 * schema, and the answer parser takes the JSON out of the text.
 */
export function anthropicModel(config: AnthropicConfig, fetchFn: typeof fetch): TextModel {
  const api = client(config, fetchFn);
  return {
    async complete(prompt: TextPrompt, { signal, maxTokens, onUsage }) {
      try {
        const request = {
          model: config.model,
          max_tokens: maxTokens ?? 16000,
          system: prompt.system,
          messages: [{ role: 'user' as const, content: userContent(prompt) }],
        };
        // A long answer has to be streamed: a silent connection may be closed before it is ready.
        const message =
          maxTokens === undefined
            ? await api.messages.create(request, { signal })
            : await api.messages.stream(request, { signal }).finalMessage();
        onUsage?.({ input: message.usage.input_tokens, output: message.usage.output_tokens });
        if (message.stop_reason === 'refusal') {
          throw new TextModelError('refused', 'The AI declined to answer.');
        }
        const text = message.content
          .flatMap((block) => (block.type === 'text' ? [block.text] : []))
          .join('');
        if (text.trim() === '')
          throw new TextModelError(
            'bad_answer',
            message.stop_reason === 'max_tokens'
              ? 'The AI ran out of tokens before it answered.'
              : 'The AI sent an empty answer.',
          );
        return text;
      } catch (error) {
        if (error instanceof TextModelError) throw error;
        throw failure(error, signal, config.key);
      }
    },
  };
}

export async function anthropicModels(
  config: Omit<AnthropicConfig, 'model'>,
  signal: AbortSignal,
  fetchFn: typeof fetch,
): Promise<{ id: string; acceptsImages: boolean | null }[]> {
  try {
    const models: { id: string; acceptsImages: boolean | null }[] = [];
    for await (const model of client(config, fetchFn).models.list({}, { signal })) {
      models.push({
        id: model.id,
        acceptsImages: model.capabilities?.image_input.supported ?? null,
      });
    }
    return models;
  } catch (error) {
    throw failure(error, signal, config.key);
  }
}
