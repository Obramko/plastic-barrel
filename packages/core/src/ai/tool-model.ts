/** A tool a model may call, with the JSON schema of its input. */
export interface ToolSpec {
  name: string;
  description: string;
  input: object;
}

export interface ToolCall {
  id: string;
  name: string;
  /** What the model gave; null when it was no JSON, which the caller answers as an error. */
  input: unknown;
}

export interface ToolResult {
  id: string;
  text: string;
  isError: boolean;
}

/** What one request used. `cached` is the part of `input` the provider had kept, where it says so. */
export interface TokenUsage {
  input: number;
  output: number;
  cached: number;
}

export interface ToolTurn {
  /** The tools the model wants called; none when it is done. */
  calls: ToolCall[];
  usage: TokenUsage;
}

/** One conversation. It only grows: what was said is sent again unchanged with every request. */
export interface ToolConversation {
  /**
   * One request. `results` answer every call of the turn before, and are empty the first time. Throws
   * `TextModelError`; an answer that was refused or cut short gives none of its calls.
   */
  next(results: readonly ToolResult[], options: { signal: AbortSignal }): Promise<ToolTurn>;
}

/** A model that works with tools (bot commands spec). A port beside `TextModel`; it never retries. */
export interface ToolModel {
  start(prompt: { system: string; user: string; tools: readonly ToolSpec[] }): ToolConversation;
}
