import { expect, it } from 'vitest';
import { costOf, tokensOf } from './cost.ts';

const said = (usage: object) => JSON.stringify({ usage });

it('counts the tokens of both kinds of provider, with what came from a cache', () => {
  const anthropic = said({
    input_tokens: 10,
    cache_creation_input_tokens: 200,
    cache_read_input_tokens: 3000,
    output_tokens: 40,
  });
  const openai = said({
    prompt_tokens: 500,
    prompt_tokens_details: { cached_tokens: 400 },
    completion_tokens: 60,
  });
  expect(tokensOf([anthropic])).toEqual({ input: 10, written: 200, read: 3000, output: 40 });
  expect(tokensOf([openai])).toEqual({ input: 100, written: 0, read: 400, output: 60 });
  expect(tokensOf([anthropic, openai, '<html>'])).toEqual({
    input: 110,
    written: 200,
    read: 3400,
    output: 100,
  });
});

it('prices the cache as given, else as other input', () => {
  const tokens = { input: 1e6, written: 1e6, read: 1e6, output: 1e6 };
  expect(costOf(tokens, '2/10/0.1/2.5')).toBeCloseTo(14.6);
  expect(costOf(tokens, '2/10')).toBeCloseTo(16);
  expect(costOf(tokens, '')).toBeNull();
});
