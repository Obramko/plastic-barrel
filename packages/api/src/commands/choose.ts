import { matchNames, type Named } from '@plastic-barrel/core';
import type { Button, CommandContext } from './model.ts';

/** How many answers a question offers. */
const CHOICES_MAX = 6;

/** A thing the person named: found, or the ones to choose from. */
export type Picked = { id: string } | { words: string; known: boolean; options: string[] };

/**
 * What a name stands for. `likely` puts first the ones the action can be done to, and stands in for
 * a name that fits nothing.
 */
export function pick<T extends { id: string }>(
  named: Named,
  items: readonly T[],
  nameOf: (item: T) => string,
  likely: (item: T) => boolean = () => false,
): Picked {
  const found = matchNames(named, items, nameOf);
  if (found.kind === 'one') return { id: found.item.id };
  const fit = found.kind === 'several' ? found.items : found.closest;
  const offered = fit.length > 0 ? fit : items.filter(likely);
  return {
    words: named.words === '' ? (named.names[0] ?? '') : named.words,
    known: found.kind === 'several',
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
