/** What a text model is asked: standing instructions and the request itself. */
export interface TextPrompt {
  system: string;
  user: string;
}

/**
 * A model that answers text with text (colour suggestions spec, "Where the code goes"). A port:
 * the providers are in `adapter-ai`, tests give a fake. It never retries on its own.
 */
export interface TextModel {
  /**
   * The model's answer. With `json` the provider is asked for JSON where it can be. Throws
   * `TextModelError`; stops when `signal` aborts.
   */
  complete(prompt: TextPrompt, options: { json: boolean; signal: AbortSignal }): Promise<string>;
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
