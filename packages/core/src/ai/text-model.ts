/** A picture that goes with a request. */
export interface PromptImage {
  type: 'image/jpeg';
  data: Uint8Array;
}

/** What a text model is asked: standing instructions and the request itself. */
export interface TextPrompt {
  system: string;
  user: string;
  /** Pictures the request is about; only a model that accepts images takes them. */
  images?: readonly PromptImage[];
}

/** The tokens of one request; `thinking` is the part of the output a provider tells apart. */
export interface TokenUse {
  input: number;
  output: number;
  thinking?: number;
}

/**
 * A model that answers text with text (colour suggestions spec, "Where the code goes"). A port:
 * the providers are in `adapter-ai`, tests give a fake. It never retries on its own.
 */
export interface TextModel {
  /**
   * The model's answer. With `json` the provider is asked for JSON where it can be. Throws
   * `TextModelError`; stops when `signal` aborts. `maxTokens` asks for room for a long answer, the
   * model's thinking included; a provider without such a limit ignores it. `effort`
   * asks for little thinking, for an answer a person waits for; a model that cannot, or that was not
   * tried so, thinks as usual. `onUsage` hears what a request used, from a provider that tells.
   */
  complete(
    prompt: TextPrompt,
    options: {
      json: boolean;
      signal: AbortSignal;
      maxTokens?: number;
      effort?: 'low';
      onUsage?: (tokens: TokenUse) => void;
    },
  ): Promise<string>;
}

/** Why a model gave no usable answer, in words a person can act on. */
export type TextModelFailure =
  | 'timeout'
  | 'rate_limited'
  /** The provider rejected the key: HTTP 401 or 403 (AI key expiry spec). */
  | 'key_rejected'
  | 'refused'
  | 'unreachable'
  | 'bad_answer';

export class TextModelError extends Error {
  readonly failure: TextModelFailure;

  constructor(failure: TextModelFailure, message: string) {
    super(message);
    this.failure = failure;
  }
}
