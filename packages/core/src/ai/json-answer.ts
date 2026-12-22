import { TextModelError } from './text-model.ts';

export function badAnswer(reason: string): TextModelError {
  return new TextModelError('bad_answer', `The model's answer is not usable: ${reason}`);
}

/**
 * The list under `key` of the JSON object in a model's answer. Tolerates a reasoning block, code
 * fences and prose around the JSON; anything else is a `bad_answer`.
 */
export function listInAnswer(text: string, key: string): unknown[] {
  const visible = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  const start = visible.indexOf('{');
  const end = visible.lastIndexOf('}');
  if (start < 0 || end < start) throw badAnswer('no JSON');
  let data: unknown;
  try {
    data = JSON.parse(visible.slice(start, end + 1));
  } catch {
    throw badAnswer('broken JSON');
  }
  const list =
    typeof data === 'object' && data !== null ? (data as Record<string, unknown>)[key] : undefined;
  if (!Array.isArray(list)) throw badAnswer(`no list of ${key}`);
  return list;
}
