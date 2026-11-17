import { type Clock, strayHeat } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { ChannelLink } from './links.ts';
import { statusText, text } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/**
 * The answer to `/status` in a linked chat, in the language of its link (spec 4.8.4a): the
 * scheduler's mode and every printer's state, or why not.
 */
export async function statusReply(
  client: Client,
  link: ChannelLink,
  clock: Clock,
): Promise<string> {
  const language = link.language;
  if (!link.permissions.includes('printers.view')) return text(language).noPrinters;
  const [{ data }, runs, scheduler] = await Promise.all([
    client.GET('/api/printers'),
    client.GET('/api/print-runs', { params: { query: { open: true } } }),
    client.GET('/api/scheduler/mode'),
  ]);
  if (data === undefined) return text(language).apiDown;
  const now = clock.now().toISOString();
  // Without the runs, no heat can be told apart from a start's: all of it counts as heating.
  const open = runs.data === undefined ? null : new Set(runs.data.map((run) => run.printerId));
  const printers = data.map((printer) => ({
    ...printer,
    strayHeat: open !== null && strayHeat(printer, open.has(printer.id)),
  }));
  // Without the mode the status goes out without its first line.
  const mode = scheduler.data?.mode ?? null;
  return statusText(language, link.timeZone, printers, now, mode);
}
