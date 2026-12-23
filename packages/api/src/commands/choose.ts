import { type Draft, foldText, matchNames, type Named, numberWritten } from '@plastic-barrel/core';
import type { Button, CommandContext } from './model.ts';

/** How many answers a question offers. */
export const CHOICES_MAX = 6;

/** A thing the person named: found, with its name, or the ones to choose from. */
export type Picked =
  | { id: string; name?: string }
  | { words: string; known: boolean; options: string[] };

/**
 * What a name stands for. A thing may go by several names. `likely` puts first the ones the action can
 * be done to, and stands in for a name that fits nothing.
 */
export function pick<T extends { id: string }>(
  named: Named,
  items: readonly T[],
  namesOf: (item: T) => string | readonly string[],
  likely: (item: T) => boolean = () => false,
): Picked {
  const known = items.flatMap((item) => [namesOf(item)].flat().map((name) => ({ item, name })));
  const found = matchNames(named, known, ({ name }) => name);
  const fit = new Set(
    (found.kind === 'one'
      ? [found.item]
      : found.kind === 'several'
        ? found.items
        : found.closest
    ).map(({ item }) => item),
  );
  const [only] = fit;
  if (found.kind !== 'none' && fit.size === 1 && only !== undefined) {
    return { id: only.id, name: [namesOf(only)].flat()[0] ?? '' };
  }
  const offered = fit.size > 0 ? [...fit] : items.filter(likely);
  return {
    words: named.words === '' ? (named.names[0] ?? '') : named.words,
    known: found.kind !== 'none',
    options: offered
      .toSorted((a, b) => Number(likely(b)) - Number(likely(a)))
      .slice(0, CHOICES_MAX)
      .map(({ id }) => id),
  };
}

/** Answers on rows of their own, with Something else and Cancel under them. */
export function answers(
  ctx: CommandContext,
  choices: Button[],
  typing: { what: 'number' | 'name'; label: string; text: string } | null,
): Button[][] {
  const { texts } = ctx;
  const last: Button[] = [{ label: texts.cancel, do: { do: 'stop' } }];
  if (typing !== null) {
    const { what, label, text } = typing;
    last.unshift({ label, do: { do: 'type', what, text } });
  }
  return [...choices.map((choice) => [choice]), last];
}

/** Do it, or not. */
export function yesOrNo(ctx: CommandContext, label: string): Button[][] {
  return [
    [
      { label, recommended: true, do: { do: 'run', how: 'run' } },
      { label: ctx.texts.no, do: { do: 'stop' } },
    ],
  ];
}

/** Where the card has something from: the person's own words, a text they forwarded, or neither. */
export function saidIn(ctx: CommandContext, said: Named | number): 'own' | 'forwarded' | 'guessed' {
  const has = (text: string) =>
    typeof said === 'number'
      ? numberWritten(text, said)
      : (said.words === '' ? said.names : [said.words]).some(
          (name) => name !== '' && foldText(text).includes(foldText(name)),
        );
  if (has(ctx.own)) return 'own';
  return ctx.forwarded !== null && has(ctx.forwarded) ? 'forwarded' : 'guessed';
}

/** A name or a number of an input that came from a forwarded text, and where in the input it is. */
export interface Mark {
  at: string[];
  name: string;
}

const isNamed = (said: object): said is Named => 'words' in said && 'names' in said;

/** What of an input came from the text the person forwarded; the input has the shape of its draft. */
export function marksOf(draft: Draft, input: object, ctx: CommandContext): Mark[] {
  const marks: Mark[] = [];
  const walk = (said: unknown, got: unknown, at: string[]) => {
    if (typeof said === 'number') {
      if (saidIn(ctx, said) === 'forwarded') marks.push({ at, name: String(said) });
    } else if (typeof said === 'object' && said !== null) {
      if (!isNamed(said)) {
        for (const [key, value] of Object.entries(said)) {
          walk(value, valueAt(got, [key]), [...at, key]);
        }
      } else if (saidIn(ctx, said) === 'forwarded') {
        const name = valueAt(got, ['name']);
        if (typeof name === 'string') marks.push({ at, name });
      }
    }
  };
  walk(draft, input, []);
  return marks;
}

/** The marks of what an answer of the person left as it was. */
export function marksLeft(marks: readonly Mark[], before: object, after: object): Mark[] {
  const same = ({ at }: Mark) =>
    JSON.stringify(valueAt(before, at)) === JSON.stringify(valueAt(after, at));
  return marks.filter(same);
}

function valueAt(value: unknown, at: readonly string[]): unknown {
  return at.reduce<unknown>(
    (from, key) =>
      typeof from === 'object' && from !== null
        ? (from as Record<string, unknown>)[key]
        : undefined,
    value,
  );
}

/** Whether an input still holds these words as a name that nothing at the farm has. */
export function missed(input: unknown, words: string): boolean {
  if (typeof input !== 'object' || input === null) return false;
  if ('known' in input && 'words' in input) return !input.known && input.words === words;
  return Object.values(input).some((value) => missed(value, words));
}
