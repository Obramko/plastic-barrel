import {
  type TextModel,
  TextModelError,
  type TextPrompt,
  type ToolModel,
} from '@plastic-barrel/core';
import { failureForStatus, requestFailure, withoutKey } from './failures.ts';

export interface OpenAiConfig {
  baseUrl: string;
  model: string;
  key: string | null;
}

const url = (baseUrl: string, path: string) => `${baseUrl.replace(/\/+$/, '')}/${path}`;

function headers(key: string | null): Record<string, string> {
  return key === null || key === '' ? {} : { authorization: `Bearer ${key}` };
}

/** Throws a `TextModelError` for an answer that is not 2xx, with the provider's own words. */
async function checkStatus(response: Response, key: string | null): Promise<void> {
  if (response.ok) return;
  let detail = response.statusText;
  try {
    const body = (await response.json()) as { error?: { message?: unknown } | string };
    const message = typeof body.error === 'string' ? body.error : body.error?.message;
    if (typeof message === 'string') detail = message;
  } catch {
    // The status says enough.
  }
  throw new TextModelError(
    failureForStatus(response.status),
    withoutKey(`The AI answered ${response.status}: ${detail}`, key),
  );
}

/** The request as plain text, which every provider takes, or as parts when it has pictures. */
function userContent({ user, images = [] }: TextPrompt) {
  if (images.length === 0) return user;
  return [
    { type: 'text', text: user },
    ...images.map(({ type, data }) => ({
      type: 'image_url',
      image_url: { url: `data:${type};base64,${Buffer.from(data).toString('base64')}` },
    })),
  ];
}

interface Usage {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  prompt_tokens_details?: { cached_tokens?: unknown } | null;
}

const count = (value: unknown) => (typeof value === 'number' ? value : 0);

/** Tells what a request used, where the provider says it. */
function tellUsage(
  usage: Usage | undefined,
  onUsage: ((tokens: { input: number; output: number }) => void) | undefined,
): void {
  const input = usage?.prompt_tokens;
  const output = usage?.completion_tokens;
  if (typeof input === 'number' && typeof output === 'number') onUsage?.({ input, output });
}

/** One request to `POST {base}/chat/completions`. */
async function post(
  { baseUrl, model, key }: OpenAiConfig,
  body: object,
  signal: AbortSignal,
  fetchFn: typeof fetch,
): Promise<Response> {
  const response = await fetchFn(url(baseUrl, 'chat/completions'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers(key) },
    body: JSON.stringify({ model, ...body }),
    signal,
  });
  await checkStatus(response, key);
  return response;
}

/** A model behind `POST {base}/chat/completions`, the shape most providers copy. */
export function openAiModel(config: OpenAiConfig, fetchFn: typeof fetch): TextModel {
  return {
    async complete(prompt: TextPrompt, { json, signal, onUsage }) {
      try {
        const response = await post(
          config,
          {
            messages: [
              { role: 'system', content: prompt.system },
              { role: 'user', content: userContent(prompt) },
            ],
            ...(json ? { response_format: { type: 'json_object' } } : {}),
          },
          signal,
          fetchFn,
        );
        const body = (await response.json()) as {
          choices?: { message?: { content?: unknown } }[];
          usage?: Usage;
        };
        tellUsage(body.usage, onUsage);
        const content = body.choices?.[0]?.message?.content;
        if (typeof content !== 'string' || content.trim() === '') {
          throw new TextModelError('bad_answer', 'The AI sent an empty answer.');
        }
        return content;
      } catch (error) {
        throw requestFailure(error, signal, config.key);
      }
    },
  };
}

interface ToolMessage {
  tool_calls?: { id: string; function: { name: string; arguments?: string | null } }[] | null;
}

/** The arguments of a call: a string that should hold JSON, and is empty for none. */
function argumentsOf(given: string | null | undefined): unknown {
  if (given == null || given.trim() === '') return {};
  try {
    return JSON.parse(given);
  } catch {
    return null;
  }
}

/** A model that works with tools behind `POST {base}/chat/completions`. */
export function openAiToolModel(config: OpenAiConfig, fetchFn: typeof fetch): ToolModel {
  return {
    start({ system, user, tools }) {
      const messages: object[] = [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ];
      const specs = tools.map(({ name, description, input }) => ({
        type: 'function',
        function: { name, description, parameters: input },
      }));
      return {
        async next(results, { signal }) {
          messages.push(
            ...results.map(({ id, text }) => ({ role: 'tool', tool_call_id: id, content: text })),
          );
          try {
            const request = { messages, tools: specs, tool_choice: 'auto' };
            const response = await post(config, request, signal, fetchFn);
            const body = (await response.json()) as {
              choices?: { finish_reason?: unknown; message?: ToolMessage }[];
              usage?: Usage;
            };
            const { message, finish_reason: finish } = body.choices?.[0] ?? {};
            if (message === undefined) {
              throw new TextModelError('bad_answer', 'The AI sent an empty answer.');
            }
            if (finish === 'content_filter') {
              throw new TextModelError('refused', 'The AI declined to answer.');
            }
            if (finish === 'length') {
              throw new TextModelError('bad_answer', 'The AI ran out of tokens.');
            }
            messages.push(message);
            return {
              calls: (message.tool_calls ?? []).map(
                ({ id, function: { name, arguments: given } }) => ({
                  id,
                  name,
                  input: argumentsOf(given),
                }),
              ),
              usage: {
                input: count(body.usage?.prompt_tokens),
                output: count(body.usage?.completion_tokens),
                cached: count(body.usage?.prompt_tokens_details?.cached_tokens),
              },
            };
          } catch (error) {
            throw requestFailure(error, signal, config.key);
          }
        },
      };
    },
  };
}

/** `GET {base}/models`; image input is known only where the provider lists input kinds. */
export async function openAiModels(
  config: Omit<OpenAiConfig, 'model'>,
  signal: AbortSignal,
  fetchFn: typeof fetch,
): Promise<{ id: string; acceptsImages: boolean | null }[]> {
  try {
    const response = await fetchFn(url(config.baseUrl, 'models'), {
      headers: headers(config.key),
      signal,
    });
    await checkStatus(response, config.key);
    const body = (await response.json()) as {
      data?: { id?: unknown; architecture?: { input_modalities?: unknown } }[];
    };
    return (body.data ?? []).flatMap((model) => {
      if (typeof model.id !== 'string') return [];
      const inputs = model.architecture?.input_modalities;
      return [
        { id: model.id, acceptsImages: Array.isArray(inputs) ? inputs.includes('image') : null },
      ];
    });
  } catch (error) {
    throw requestFailure(error, signal, config.key);
  }
}
