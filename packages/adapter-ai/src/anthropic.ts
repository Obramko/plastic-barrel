import Anthropic from '@anthropic-ai/sdk';
import {
  type TextModel,
  TextModelError,
  type TextPrompt,
  type ToolModel,
} from '@plastic-barrel/core';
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
 * The models that take a lower effort and whose answers stayed as right with it in
 * `tools/question-trial`. Others think as they do on their own: some refuse the setting.
 */
const TRIED_AT_LOW_EFFORT: ReadonlySet<string> = new Set(['claude-haiku-5-5']);

/**
 * A Claude model through the Messages API. JSON is asked for in the prompt: the farm sends no
 * schema, and the answer parser takes the JSON out of the text.
 */
export function anthropicModel(config: AnthropicConfig, fetchFn: typeof fetch): TextModel {
  const api = client(config, fetchFn);
  return {
    async complete(prompt: TextPrompt, { signal, maxTokens, effort, onUsage }) {
      try {
        const request = {
          model: config.model,
          max_tokens: maxTokens ?? 16000,
          system: prompt.system,
          messages: [{ role: 'user' as const, content: userContent(prompt) }],
          ...(effort !== undefined && TRIED_AT_LOW_EFFORT.has(config.model)
            ? { output_config: { effort } }
            : {}),
        };
        // A long answer has to be streamed: a silent connection may be closed before it is ready.
        const message =
          maxTokens === undefined
            ? await api.messages.create(request, { signal })
            : await api.messages.stream(request, { signal }).finalMessage();
        const { input_tokens: input, output_tokens: output, output_tokens_details } = message.usage;
        const thinking = output_tokens_details?.thinking_tokens;
        onUsage?.({ input, output, ...(thinking === undefined ? {} : { thinking }) });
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

/**
 * A Claude model that works with tools. The whole conversation goes with every request, unchanged:
 * its thinking is bound to what came before it. Caching keeps that cheap.
 */
export function anthropicToolModel(config: AnthropicConfig, fetchFn: typeof fetch): ToolModel {
  const api = client(config, fetchFn);
  return {
    start({ system, user, tools }) {
      const messages: Anthropic.MessageParam[] = [{ role: 'user', content: user }];
      const specs = tools.map(({ name, description, input }) => ({
        name,
        description,
        input_schema: input as Anthropic.Tool.InputSchema,
      }));
      return {
        async next(results, { signal }) {
          if (results.length > 0) {
            messages.push({
              role: 'user',
              content: results.map(({ id, text, isError }) => ({
                type: 'tool_result' as const,
                tool_use_id: id,
                content: text,
                is_error: isError,
              })),
            });
          }
          try {
            const message = await api.messages.create(
              {
                model: config.model,
                max_tokens: 16000,
                system,
                messages,
                tools: specs,
                // Newer models take no other choice than this one.
                tool_choice: { type: 'auto' },
                cache_control: { type: 'ephemeral' },
              },
              { signal },
            );
            const { usage } = message;
            // Newer than the SDK's list: the calls of such an answer do not fit their schema.
            const stop: string | null = message.stop_reason;
            if (stop === 'refusal') {
              throw new TextModelError('refused', 'The AI declined to answer.');
            }
            if (stop !== 'tool_use' && stop !== 'end_turn' && stop !== 'stop_sequence') {
              throw new TextModelError('bad_answer', `The AI stopped before it was done: ${stop}.`);
            }
            messages.push({ role: 'assistant', content: message.content });
            const cached = usage.cache_read_input_tokens ?? 0;
            return {
              calls: message.content.flatMap((block) =>
                block.type === 'tool_use'
                  ? [{ id: block.id, name: block.name, input: block.input }]
                  : [],
              ),
              usage: {
                input: usage.input_tokens + cached + (usage.cache_creation_input_tokens ?? 0),
                output: usage.output_tokens,
                cached,
              },
            };
          } catch (error) {
            if (error instanceof TextModelError) throw error;
            throw failure(error, signal, config.key);
          }
        },
      };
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
