import { type CommandTexts, commandTexts, LANGUAGES, type QueuePreset } from '@plastic-barrel/core';
import type { BookQueue } from './book.ts';
import type { CommandContext } from './model.ts';

/**
 * A preset goes by its name in every language of the app, and by the one a person gave it. The name
 * the person sees comes first.
 */
export const queueNames =
  (texts: CommandTexts) =>
  (queue: BookQueue): string[] => {
    const { preset } = queue;
    const presets =
      preset === null ? [] : LANGUAGES.map((language) => commandTexts(language).presets[preset]);
    return [queueName(queue, texts), ...presets];
  };

export function queueName(
  queue: { name: string | null; preset: QueuePreset | null },
  texts: CommandTexts,
) {
  return queue.name ?? (queue.preset === null ? '' : texts.presets[queue.preset]);
}

/** The queue's name, with its location or printer when there are several. */
export async function placeOf(queue: BookQueue, ctx: CommandContext): Promise<string> {
  const name = queueName(queue, ctx.texts);
  if (queue.owner.kind === 'printer') {
    const printer = (await ctx.book.printers()).find(({ id }) => id === queue.owner.id);
    return printer === undefined ? name : `${name}, ${printer.name}`;
  }
  const locations = await ctx.book.locations();
  const location = locations.find(({ id }) => id === queue.owner.id);
  return locations.length < 2 || location === undefined ? name : `${name}, ${location.name}`;
}
