import { TextModelError } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { checkConnection, listModels, textModelFor } from './connect.ts';
import { AI_PRESETS } from './presets.ts';

interface Seen {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

const KEY = 'sk-secret-whiskers-123';

/** A fetch that records each request and answers with `answer`. */
function fakeFetch(answer: (seen: Seen) => Response | Promise<Response>): {
  fetchFn: typeof fetch;
  seen: Seen[];
} {
  const seen: Seen[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.signal.aborted) throw request.signal.reason;
    const text = await request.text();
    const one: Seen = {
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: text === '' ? null : JSON.parse(text),
    };
    seen.push(one);
    return Promise.race([
      Promise.resolve(answer(one)),
      new Promise<never>((_, reject) => {
        if (request.signal.aborted) reject(request.signal.reason);
        request.signal.addEventListener('abort', () => reject(request.signal.reason));
      }),
    ]);
  }) as typeof fetch;
  return { fetchFn, seen };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const prompt = { system: 'Sort cat toys.', user: 'Feather clip: red' };
const image = { type: 'image/jpeg' as const, data: Uint8Array.of(0xff, 0xd8, 0xff) };
const signal = () => new AbortController().signal;

const openai = {
  kind: 'openai' as const,
  baseUrl: 'https://ai.example/v1',
  model: 'tabby-1',
  key: KEY,
};
const anthropic = {
  kind: 'anthropic' as const,
  baseUrl: 'https://claude.example',
  model: 'claude-haiku-5-5',
  key: KEY,
};

const choices = (text: string) => ({
  choices: [{ message: { role: 'assistant', content: text } }],
});
const chatAnswer = (text: string) => json(200, choices(text));
const messageAnswer = (text: string, stop = 'end_turn') =>
  json(200, {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content: [{ type: 'text', text }],
    stop_reason: stop,
    usage: { input_tokens: 1, output_tokens: 1 },
  });

async function failureOf(run: () => Promise<unknown>): Promise<TextModelError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof TextModelError) return error;
    throw error;
  }
  throw new Error('no failure');
}

describe('OpenAI-compatible connection', () => {
  it('posts chat completions with a bearer key and asks for JSON', async () => {
    const { fetchFn, seen } = fakeFetch(() => chatAnswer('{"links":[]}'));
    const answer = await textModelFor(openai, fetchFn).complete(prompt, {
      json: true,
      signal: signal(),
    });
    expect(answer).toBe('{"links":[]}');
    expect(seen[0]?.url).toBe('https://ai.example/v1/chat/completions');
    expect(seen[0]?.headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(seen[0]?.body).toEqual({
      model: 'tabby-1',
      messages: [
        { role: 'system', content: 'Sort cat toys.' },
        { role: 'user', content: 'Feather clip: red' },
      ],
      response_format: { type: 'json_object' },
    });
  });

  it('tells what a request used when the provider says it', async () => {
    const used: { input: number; output: number }[] = [];
    const answers = [
      { ...choices('{}'), usage: { prompt_tokens: 900, completion_tokens: 40 } },
      choices('{}'),
    ];
    const { fetchFn } = fakeFetch(() => json(200, answers.shift()));
    const model = textModelFor(openai, fetchFn);
    const options = {
      json: true,
      signal: signal(),
      onUsage: (tokens: { input: number; output: number }) => used.push(tokens),
    };
    await model.complete(prompt, options);
    await model.complete(prompt, options);
    expect(used).toEqual([{ input: 900, output: 40 }]);
  });

  it('sends pictures after the text', async () => {
    const { fetchFn, seen } = fakeFetch(() => chatAnswer('ok'));
    await textModelFor(openai, fetchFn).complete(
      { ...prompt, images: [image] },
      { json: false, signal: signal() },
    );
    expect(seen[0]?.body).toMatchObject({
      messages: [
        { role: 'system', content: 'Sort cat toys.' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Feather clip: red' },
            { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/' } },
          ],
        },
      ],
    });
  });

  it('sends no authorization without a key and no JSON mode when not asked', async () => {
    const { fetchFn, seen } = fakeFetch(() => chatAnswer('ok'));
    await textModelFor(
      { ...openai, baseUrl: 'https://ai.example/v1/', key: null },
      fetchFn,
    ).complete(prompt, {
      json: false,
      signal: signal(),
    });
    expect(seen[0]?.url).toBe('https://ai.example/v1/chat/completions');
    expect(seen[0]?.headers.has('authorization')).toBe(false);
    expect(seen[0]?.body).not.toHaveProperty('response_format');
  });

  it.each([
    [429, 'rate_limited'],
    [401, 'key_rejected'],
    [403, 'key_rejected'],
    [400, 'refused'],
    [404, 'refused'],
    [500, 'unreachable'],
  ] as const)('maps HTTP %i to %s without the key in the message', async (status, failure) => {
    const { fetchFn } = fakeFetch(() => json(status, { error: { message: `bad key ${KEY}` } }));
    const error = await failureOf(() =>
      textModelFor(openai, fetchFn).complete(prompt, { json: false, signal: signal() }),
    );
    expect(error.failure).toBe(failure);
    expect(error.message).not.toContain(KEY);
  });

  it('maps a network error to unreachable and an abort to timeout', async () => {
    const down = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    expect(
      (
        await failureOf(() =>
          textModelFor(openai, down.fetchFn).complete(prompt, { json: false, signal: signal() }),
        )
      ).failure,
    ).toBe('unreachable');

    const slow = fakeFetch(() => new Promise<Response>(() => {}));
    const controller = new AbortController();
    const pending = textModelFor(openai, slow.fetchFn).complete(prompt, {
      json: false,
      signal: controller.signal,
    });
    controller.abort(new DOMException('limit', 'TimeoutError'));
    expect((await failureOf(() => pending)).failure).toBe('timeout');
  });

  it('calls an empty or odd answer a bad answer', async () => {
    const { fetchFn } = fakeFetch(() => json(200, { choices: [] }));
    expect(
      (
        await failureOf(() =>
          textModelFor(openai, fetchFn).complete(prompt, { json: false, signal: signal() }),
        )
      ).failure,
    ).toBe('bad_answer');
  });

  it('lists models with image input where the provider says so', async () => {
    const { fetchFn, seen } = fakeFetch(() =>
      json(200, {
        data: [
          { id: 'tabby-1', architecture: { input_modalities: ['text', 'image'] } },
          { id: 'tabby-2', architecture: { input_modalities: ['text'] } },
          { id: 'tabby-3' },
        ],
      }),
    );
    const models = await listModels(
      { kind: 'openai', baseUrl: openai.baseUrl, key: KEY },
      signal(),
      fetchFn,
    );
    expect(seen[0]?.url).toBe('https://ai.example/v1/models');
    expect(models).toEqual([
      { id: 'tabby-1', acceptsImages: true },
      { id: 'tabby-2', acceptsImages: false },
      { id: 'tabby-3', acceptsImages: null },
    ]);
  });
});

describe('Anthropic connection', () => {
  it('sends pictures before the text', async () => {
    const { fetchFn, seen } = fakeFetch(() => messageAnswer('ok'));
    await textModelFor(anthropic, fetchFn).complete(
      { ...prompt, images: [image] },
      { json: false, signal: signal() },
    );
    expect(seen[0]?.body).toMatchObject({
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/' },
            },
            { type: 'text', text: 'Feather clip: red' },
          ],
        },
      ],
    });
  });

  it('posts a message with the key, the API version and no retries', async () => {
    const { fetchFn, seen } = fakeFetch(() => messageAnswer('{"links":[]}'));
    const answer = await textModelFor(anthropic, fetchFn).complete(prompt, {
      json: true,
      signal: signal(),
    });
    expect(answer).toBe('{"links":[]}');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('https://claude.example/v1/messages');
    expect(seen[0]?.headers.get('x-api-key') ?? seen[0]?.headers.get('authorization')).toContain(
      KEY,
    );
    expect(seen[0]?.headers.get('anthropic-version')).toBeTruthy();
    expect(seen[0]?.body).toMatchObject({
      model: 'claude-haiku-5-5',
      system: 'Sort cat toys.',
      messages: [{ role: 'user', content: 'Feather clip: red' }],
    });
  });

  it.each([
    [429, 'rate_limited'],
    [529, 'rate_limited'],
    [401, 'key_rejected'],
    [403, 'key_rejected'],
    [400, 'refused'],
    [500, 'unreachable'],
  ] as const)('maps HTTP %i to %s without retrying or showing the key', async (status, failure) => {
    const { fetchFn, seen } = fakeFetch(() =>
      json(status, { type: 'error', error: { type: 'error', message: `bad key ${KEY}` } }),
    );
    const error = await failureOf(() =>
      textModelFor(anthropic, fetchFn).complete(prompt, { json: false, signal: signal() }),
    );
    expect(error.failure).toBe(failure);
    expect(error.message).not.toContain(KEY);
    expect(seen).toHaveLength(1);
  });

  it.each([
    ['claude-haiku-5-5', { effort: 'low' }],
    // Not tried at a low effort, or known to refuse the setting.
    ['claude-sonnet-5-6', undefined],
    ['claude-haiku-4-5', undefined],
  ])('asks %s to think little only where its answers stay right', async (model, sent) => {
    const { fetchFn, seen } = fakeFetch(() => messageAnswer('{"links":[]}'));
    const ask = (options: { effort?: 'low' }) =>
      textModelFor({ ...anthropic, model }, fetchFn).complete(prompt, {
        json: true,
        signal: signal(),
        ...options,
      });
    await ask({ effort: 'low' });
    await ask({});
    const [little, usual] = seen.map(({ body }) => body as { output_config?: object });
    expect(little?.output_config).toEqual(sent);
    expect(usual).not.toHaveProperty('output_config');
  });

  it('tells how much of an answer was thinking', async () => {
    const { fetchFn } = fakeFetch(async () => {
      const message = (await messageAnswer('ok').json()) as { usage: object };
      message.usage = {
        input_tokens: 900,
        output_tokens: 500,
        output_tokens_details: { thinking_tokens: 380 },
      };
      return json(200, message);
    });
    const used: object[] = [];
    await textModelFor(anthropic, fetchFn).complete(prompt, {
      json: true,
      signal: signal(),
      onUsage: (tokens) => used.push(tokens),
    });
    expect(used).toEqual([{ input: 900, output: 500, thinking: 380 }]);
  });

  it('streams an answer that may be long', async () => {
    const events = [
      {
        type: 'message_start',
        message: {
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'claude-haiku-5-5',
          content: [],
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'red ' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'feathers' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ];
    const { fetchFn, seen } = fakeFetch(
      () =>
        new Response(
          events.map((one) => `event: ${one.type}\ndata: ${JSON.stringify(one)}\n\n`).join(''),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    const used: { input: number; output: number }[] = [];
    const answer = await textModelFor(anthropic, fetchFn).complete(prompt, {
      json: true,
      signal: signal(),
      maxTokens: 64_000,
      onUsage: (tokens) => used.push(tokens),
    });
    expect(answer).toBe('red feathers');
    expect(used).toEqual([{ input: 1, output: 2 }]);
    expect(seen[0]?.body).toMatchObject({ max_tokens: 64_000, stream: true });
  });

  it('says when the model ran out of tokens before it answered', async () => {
    const { fetchFn } = fakeFetch(() => messageAnswer('', 'max_tokens'));
    const error = await failureOf(() =>
      textModelFor(anthropic, fetchFn).complete(prompt, { json: false, signal: signal() }),
    );
    expect(error.failure).toBe('bad_answer');
    expect(error.message).toContain('ran out of tokens');
  });

  it('calls a refusal refused', async () => {
    const { fetchFn } = fakeFetch(() => messageAnswer('', 'refusal'));
    expect(
      (
        await failureOf(() =>
          textModelFor(anthropic, fetchFn).complete(prompt, { json: false, signal: signal() }),
        )
      ).failure,
    ).toBe('refused');
  });

  it('lists models with their image input', async () => {
    const { fetchFn, seen } = fakeFetch(() =>
      json(200, {
        data: [
          {
            type: 'model',
            id: 'claude-haiku-5-5',
            display_name: 'Haiku',
            created_at: '2026-01-01T00:00:00Z',
            capabilities: { image_input: { supported: true } },
          },
          {
            type: 'model',
            id: 'claude-old',
            display_name: 'Old',
            created_at: '2025-01-01T00:00:00Z',
            capabilities: null,
          },
        ],
        has_more: false,
        first_id: 'claude-haiku-5-5',
        last_id: 'claude-old',
      }),
    );
    const models = await listModels(
      { kind: 'anthropic', baseUrl: anthropic.baseUrl, key: KEY },
      signal(),
      fetchFn,
    );
    expect(seen[0]?.url).toContain('https://claude.example/v1/models');
    expect(models).toEqual([
      { id: 'claude-haiku-5-5', acceptsImages: true },
      { id: 'claude-old', acceptsImages: null },
    ]);
  });
});

describe('checkConnection', () => {
  it('asks the model a short question and reports how long it took', async () => {
    const { fetchFn, seen } = fakeFetch(() => chatAnswer('OK'));
    const result = await checkConnection(openai, signal(), fetchFn);
    expect(seen).toHaveLength(1);
    expect(result.ms).toBeGreaterThanOrEqual(0);
  });
});

describe('AI_PRESETS', () => {
  it('has unique ids and an address for every preset whose address is fixed', () => {
    const ids = AI_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const preset of AI_PRESETS) {
      if (!preset.editableAddress) expect(preset.baseUrl).toMatch(/^https:\/\//);
    }
    expect(AI_PRESETS.find((preset) => preset.id === 'kilo')).toMatchObject({
      needsKey: false,
      trainingWarning: true,
    });
  });
});
