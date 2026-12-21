import { TextModelError } from './text-model.ts';

/**
 * The JSON object in a model's answer. Tolerates a reasoning block, code fences and prose around it;
 * anything else is a `bad_answer`.
 */
export function objectInAnswer(text: string): Record<string, unknown> {
  const visible = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  const start = visible.indexOf('{');
  const end = visible.lastIndexOf('}');
  try {
    const data: unknown = JSON.parse(start < 0 ? '' : visible.slice(start, end + 1));
    if (typeof data === 'object' && data !== null) return data as Record<string, unknown>;
  } catch {
    // Told below, like an answer without an object.
  }
  throw new TextModelError('bad_answer', "The model's answer holds no usable JSON object");
}
