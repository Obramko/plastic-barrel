import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { Bot, type Context } from 'grammy';
import type { LinkCache } from './links.ts';
import { languageOf, stateLabel, text } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

export interface BotDeps {
  token: string;
  /** Telegram Bot API root; tests point it at a fake server. */
  apiRoot?: string;
  client: Client;
  links: LinkCache;
  onError?: (error: unknown) => void;
}

const STATE_ORDER = ['printing', 'heating', 'paused', 'awaiting_clear', 'idle', 'error', 'offline'];

/**
 * Chat commands: /start, /link CODE, /unlink, /status. Chats that are not linked only ever get the
 * help text, never anything about the farm. A chat links as `private` or `group` from its Telegram
 * chat type.
 */
export function createBot(deps: BotDeps): Bot {
  const bot = new Bot(
    deps.token,
    deps.apiRoot === undefined ? {} : { client: { apiRoot: deps.apiRoot } },
  );
  const t = (ctx: Context) => text(languageOf(ctx.from?.language_code));
  const address = (ctx: Context) => String(ctx.chat?.id ?? '');

  const help = (ctx: Context) => ctx.reply(t(ctx).help);
  bot.command(['start', 'help'], help);

  bot.command('link', async (ctx) => {
    const code = ctx.match.trim();
    if (code === '') return help(ctx);
    const { data, response } = await deps.client.POST('/api/channel-links/redeem', {
      body: {
        channel: 'telegram',
        address: address(ctx),
        code,
        chatKind: ctx.chat?.type === 'private' ? 'private' : 'group',
        ...(ctx.from?.language_code === undefined ? {} : { locale: ctx.from.language_code }),
      },
    });
    deps.links.invalidate();
    if (data !== undefined) return ctx.reply(t(ctx).linked(data.username));
    return ctx.reply(response.status === 400 ? t(ctx).badCode : t(ctx).apiDown);
  });

  bot.command('unlink', async (ctx) => {
    const link = await deps.links.get(address(ctx));
    if (link === null) return help(ctx);
    await deps.client.DELETE('/api/channel-links/{channel}/{address}', {
      params: { path: { channel: 'telegram', address: address(ctx) } },
    });
    deps.links.invalidate();
    return ctx.reply(text(link.language).unlinked);
  });

  // A linked chat is answered in the language of its link (spec 4.8.4a), not of the sender's app.
  bot.command('status', async (ctx) => {
    const link = await deps.links.get(address(ctx));
    if (link === null) return help(ctx);
    const language = link.language;
    if (!link.permissions.includes('printers.view')) return ctx.reply(text(language).noPrinters);
    const { data } = await deps.client.GET('/api/printers');
    if (data === undefined) return ctx.reply(text(language).apiDown);
    const counts = new Map<string, number>();
    for (const printer of data) counts.set(printer.state, (counts.get(printer.state) ?? 0) + 1);
    const parts = STATE_ORDER.filter((state) => counts.has(state)).map(
      (state) => `${stateLabel(language, state)} ${counts.get(state)}`,
    );
    const needsCheck = data.filter((printer) => printer.needsCheck !== null).length;
    if (needsCheck > 0) parts.push(text(language).needsCheck(needsCheck));
    return ctx.reply(text(language).status(parts));
  });

  bot.on('message', help);
  bot.catch((error) => deps.onError?.(error));
  return bot;
}
