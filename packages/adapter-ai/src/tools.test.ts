import { TextModelError, type ToolSpec } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { checkTools, toolModelFor } from './connect.ts';

const KEY = 'sk-secret-whiskers-123';
type Body = Record<string, unknown> & { messages: Record<string, unknown>[] };

/** A provider that answers with these bodies in turn and records what it was sent. */
function provider(answers: { status?: number; body: unknown }[]) {
  const seen: Body[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    seen.push((await new Request(input, init).json()) as Body);
    const next = answers.shift();
    return Response.json(next?.body ?? {}, { status: next?.status ?? 200 });
  }) as typeof fetch;
  return { fetchFn, seen };
}

const openai = {
  kind: 'openai' as const,
  baseUrl: 'https://ai.example/v1',
  model: 'tabby-1',
  key: KEY,
};
const anthropic = {
  kind: 'anthropic' as const,
  baseUrl: 'https://claude.example',
  model: 'claude-sonnet-5-6',
  key: KEY,
};
const tools: ToolSpec[] = [
  {
    name: 'list_printers',
    description: 'The printers.',
    input: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'pause_print',
    description: 'Pause a print.',
    input: { type: 'object', properties: { printer: { type: 'string' } }, required: ['printer'] },
  },
];
const prompt = { system: 'Mind the cats.', user: 'Pause Tiger and Luna.', tools };
const signal = () => new AbortController().signal;
const results = [
  { id: 'c1', text: 'Tiger prints.', isError: false },
  { id: 'c2', text: 'No such printer.', isError: true },
];

const claude = (content: unknown[], stop = 'tool_use') => ({
  body: {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-6',
    content,
    stop_reason: stop,
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 200,
      cache_creation_input_tokens: 30,
    },
  },
});
const claudeCalls = [
  { type: 'thinking', thinking: '', signature: 'paw-print' },
  { type: 'tool_use', id: 'c1', name: 'list_printers', input: {} },
  { type: 'tool_use', id: 'c2', name: 'pause_print', input: { printer: 'Luna' } },
];

const chat = (message: object, finish = 'tool_calls') => ({
  body: {
    choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', ...message } }],
    usage: { prompt_tokens: 240, completion_tokens: 5 },
  },
});
const call = (id: string, name: string, args: string) => ({
  id,
  type: 'function',
  function: { name, arguments: args },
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

describe('a conversation with tools through the Messages API', () => {
  it('gives the calls, and sends every result in one message after them', async () => {
    const { fetchFn, seen } = provider([
      claude(claudeCalls),
      claude([{ type: 'text', text: 'Done.' }], 'end_turn'),
    ]);
    const conversation = toolModelFor(anthropic, fetchFn).start(prompt);
    const first = await conversation.next([], { signal: signal() });
    expect(first).toEqual({
      calls: [
        { id: 'c1', name: 'list_printers', input: {} },
        { id: 'c2', name: 'pause_print', input: { printer: 'Luna' } },
      ],
      usage: { input: 240, output: 5, cached: 200 },
    });
    expect(seen[0]).toMatchObject({
      model: 'claude-sonnet-5-6',
      system: 'Mind the cats.',
      tool_choice: { type: 'auto' },
      cache_control: { type: 'ephemeral' },
      messages: [{ role: 'user', content: 'Pause Tiger and Luna.' }],
      tools: [
        { name: 'list_printers', description: 'The printers.', input_schema: tools[0]?.input },
        { name: 'pause_print' },
      ],
    });
    expect((await conversation.next(results, { signal: signal() })).calls).toEqual([]);
    expect(seen[1]?.tools).toEqual(seen[0]?.tools);
    expect(seen[1]?.messages).toEqual([
      { role: 'user', content: 'Pause Tiger and Luna.' },
      { role: 'assistant', content: claudeCalls },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'c1', content: 'Tiger prints.', is_error: false },
          { type: 'tool_result', tool_use_id: 'c2', content: 'No such printer.', is_error: true },
        ],
      },
    ]);
  });

  it.each([
    ['refusal', 'refused'],
    ['schema_enforcement_failed', 'bad_answer'],
    ['max_tokens', 'bad_answer'],
  ])('gives none of the calls of an answer that stopped with %s', async (stop, failure) => {
    const { fetchFn } = provider([claude(claudeCalls, stop)]);
    const conversation = toolModelFor(anthropic, fetchFn).start(prompt);
    const error = await failureOf(() => conversation.next([], { signal: signal() }));
    expect(error.failure).toBe(failure);
  });
});

describe('a conversation with tools through chat completions', () => {
  it('gives the calls, and sends a message for each result after them', async () => {
    const said = {
      content: null,
      reasoning: 'purr',
      tool_calls: [
        call('c1', 'list_printers', ''),
        call('c2', 'pause_print', '{"printer":"Luna"}'),
      ],
    };
    const { fetchFn, seen } = provider([chat(said), chat({ content: 'Done.' }, 'stop')]);
    const conversation = toolModelFor(openai, fetchFn).start(prompt);
    expect(await conversation.next([], { signal: signal() })).toEqual({
      calls: [
        { id: 'c1', name: 'list_printers', input: {} },
        { id: 'c2', name: 'pause_print', input: { printer: 'Luna' } },
      ],
      usage: { input: 240, output: 5, cached: 0 },
    });
    expect(seen[0]).toMatchObject({
      model: 'tabby-1',
      tool_choice: 'auto',
      tools: [
        {
          type: 'function',
          function: {
            name: 'list_printers',
            description: 'The printers.',
            parameters: tools[0]?.input,
          },
        },
        { type: 'function', function: { name: 'pause_print' } },
      ],
    });
    expect((await conversation.next(results, { signal: signal() })).calls).toEqual([]);
    expect(seen[1]?.messages).toEqual([
      { role: 'system', content: 'Mind the cats.' },
      { role: 'user', content: 'Pause Tiger and Luna.' },
      { role: 'assistant', ...said },
      { role: 'tool', tool_call_id: 'c1', content: 'Tiger prints.' },
      { role: 'tool', tool_call_id: 'c2', content: 'No such printer.' },
    ]);
  });

  it('gives null for arguments that are not JSON, so that the caller can say so', async () => {
    const { fetchFn } = provider([
      chat({ content: null, tool_calls: [call('c1', 'pause_print', '{"printer":')] }),
    ]);
    const { calls } = await toolModelFor(openai, fetchFn)
      .start(prompt)
      .next([], { signal: signal() });
    expect(calls).toEqual([{ id: 'c1', name: 'pause_print', input: null }]);
  });

  it('gives none of the calls of an answer that was cut or filtered', async () => {
    const said = { content: null, tool_calls: [call('c1', 'list_printers', '{}')] };
    for (const [finish, failure] of [
      ['length', 'bad_answer'],
      ['content_filter', 'refused'],
    ] as const) {
      const { fetchFn } = provider([chat(said, finish)]);
      const conversation = toolModelFor(openai, fetchFn).start(prompt);
      const error = await failureOf(() => conversation.next([], { signal: signal() }));
      expect(error.failure).toBe(failure);
    }
  });
});

describe.each([
  ['openai', openai],
  ['anthropic', anthropic],
] as const)('a failure of the %s kind', (_, config) => {
  it.each([
    [429, 'rate_limited'],
    [401, 'key_rejected'],
    [500, 'unreachable'],
  ] as const)('maps HTTP %i to %s and hides the key', async (status, failure) => {
    const { fetchFn, seen } = provider([
      { status, body: { type: 'error', error: { type: 'error', message: `bad key ${KEY}` } } },
    ]);
    const conversation = toolModelFor(config, fetchFn).start(prompt);
    const error = await failureOf(() => conversation.next([], { signal: signal() }));
    expect(error.failure).toBe(failure);
    expect(error.message).not.toContain(KEY);
    expect(seen).toHaveLength(1);
  });

  it('is a timeout when the time is up', async () => {
    const { fetchFn } = provider([]);
    const conversation = toolModelFor(config, fetchFn).start(prompt);
    const error = await failureOf(() => conversation.next([], { signal: AbortSignal.abort() }));
    expect(error.failure).toBe('timeout');
  });
});

describe('checkTools', () => {
  it('passes a model that calls the tool, and fails one that only talks', async () => {
    const calls = [{ type: 'tool_use', id: 'c1', name: 'ready', input: {} }];
    const good = provider([claude(calls)]);
    await checkTools(anthropic, signal(), good.fetchFn);
    expect(good.seen).toHaveLength(1);
    const talks = provider([chat({ content: 'I am ready.' }, 'stop')]);
    const error = await failureOf(() => checkTools(openai, signal(), talks.fetchFn));
    expect(error).toMatchObject({ failure: 'bad_answer' });
    expect(error.message).toContain('did not call');
  });
});
