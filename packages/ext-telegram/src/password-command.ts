import { type Language, languageOf, text } from '@plastic-barrel/channel-kit';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import type { LinkCache } from './links.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

const TEXT = {
  en: {
    link: (url: string) =>
      `Open this link to set a new password. It works once, for 15 minutes:\n${url}\n\nDid not ask for it? Do not send it to anyone.`,
    personal: 'A password is personal. Send /password in your own chat with me.',
    notAllowed:
      'This farm does not let me reset passwords. Ask an administrator for a link instead.',
    noAddress:
      'The farm has no public address, so I cannot make a link. Ask an administrator for one instead.',
    tooMany: 'You have asked for several links already. Try again in an hour.',
  },
  uk: {
    link: (url: string) =>
      `Відкрийте це посилання, щоб задати новий пароль. Воно спрацює один раз, протягом 15 хвилин:\n${url}\n\nВи не просили про це? Нікому його не надсилайте.`,
    personal: 'Пароль особистий. Надішліть /password у свій чат зі мною.',
    notAllowed:
      'На цій фермі мені не дозволено скидати паролі. Попросіть посилання в адміністратора.',
    noAddress:
      'Ферма не має публічної адреси, тож я не можу створити посилання. Попросіть його в адміністратора.',
    tooMany: 'Ви вже просили кілька посилань. Спробуйте за годину.',
  },
} as const satisfies Record<Language, unknown>;

/**
 * /password in a person's own linked chat answers with a one-time link that sets a new password
 * (accounts spec 4.2). The bot's token needs `passwords.reset`; without it the bot says so.
 */
export function addPasswordCommand(bot: Bot, deps: { client: Client; links: LinkCache }): void {
  bot.command('password', async (ctx) => {
    const address = String(ctx.chat.id);
    const chat = await deps.links.get(address);
    const language = chat?.language ?? languageOf(ctx.from?.language_code);
    const texts = TEXT[language];
    if (ctx.chat.type !== 'private') return ctx.reply(texts.personal);
    if (chat === null) return ctx.reply(text(language).help);
    const { data, response } = await deps.client.POST(
      '/api/channel-links/{channel}/{address}/password-reset',
      { params: { path: { channel: 'telegram', address } } },
    );
    if (data !== undefined) {
      return ctx.reply(texts.link(data.url), {
        link_preview_options: { is_disabled: true },
      });
    }
    if (response.status === 403) return ctx.reply(texts.notAllowed);
    if (response.status === 404) return ctx.reply(text(language).notLinked);
    if (response.status === 409) return ctx.reply(texts.noAddress);
    if (response.status === 429) return ctx.reply(texts.tooMany);
    return ctx.reply(text(language).apiDown);
  });
}
