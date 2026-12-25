/** The tokens of a model's answers; `input` came from no cache and went into none. */
export interface Tokens {
  input: number;
  /** Put into a cache, and read from one. */
  written: number;
  read: number;
  output: number;
}

interface Usage {
  prompt_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
  completion_tokens?: number;
  input_tokens?: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  output_tokens?: number;
}

/** The tokens of the bodies of answers. OpenAI's kind counts the cached ones as input too. */
export function tokensOf(said: readonly string[]): Tokens {
  const sum: Tokens = { input: 0, written: 0, read: 0, output: 0 };
  for (const text of said) {
    try {
      const { usage = {} } = JSON.parse(text) as { usage?: Usage };
      const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
      sum.input += (usage.prompt_tokens ?? 0) - cached + (usage.input_tokens ?? 0);
      sum.written += usage.cache_creation_input_tokens ?? 0;
      sum.read += cached + (usage.cache_read_input_tokens ?? 0);
      sum.output += (usage.completion_tokens ?? 0) + (usage.output_tokens ?? 0);
    } catch {
      // An error page has none.
    }
  }
  return sum;
}

/**
 * Dollars for the tokens at prices per million, `input/output` or `input/output/read/written`; null
 * without prices.
 */
export function costOf(tokens: Tokens, prices: string): number | null {
  const [input, output, read = input, written = input] = prices.split('/').map(Number);
  if (input === undefined || output === undefined || read === undefined || written === undefined) {
    return null;
  }
  const { input: plain, output: said, read: cached, written: kept } = tokens;
  return (plain * input + said * output + cached * read + kept * written) / 1e6;
}
