import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import type { Bot, Context, MiddlewareFn, Transformer } from 'grammy';
import type { ButtonRow } from './clear-buttons.ts';
import type { LinkCache } from './links.ts';
import { endTime, type Language, languageOf, quietText } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type QuietState =
  paths['/api/channel-links/{channel}/{address}/quiet-until']['get']['responses'][200]['content']['application/json'];

/** How long a silent message is remembered for the record, which asks right after sending. */
const REMEMBER_MS = 60_000;

/**
 * Quiet hours in Telegram (spec 4.8.3a). As a Bot API transformer it sends every new message to a
 * private chat without a sound while the chat's user is in a quiet stretch, unless the sender chose
 * already: a sender sets `disable_notification: false` for what must ring. It remembers which
 * messages it silenced, so the record can say they did not ring. Group chats are left alone.
 */
export class QuietSends {
  readonly #links: LinkCache;
  readonly #clock: Clock;
  /** Messages sent silently, by `address/messageId`, with when. */
  readonly #silent = new Map<string, number>();

  constructor(links: LinkCache, clock: Clock) {
    this.#links = links;
    this.#clock = clock;
  }

  /** Whether the chat at `address` is a private chat in a quiet stretch now. */
  async isQuiet(address: string): Promise<boolean> {
    const link = await this.#links.get(address).catch(() => null);
    if (link === null || link.chatKind !== 'private') return false;
    const now = this.#clock.now();
    return link.quiet.stretches.some((stretch) => stretch.from <= now && now < stretch.to);
  }

  transformer(): Transformer {
    return async (prev, method, payload, signal) => {
      if (method !== 'sendMessage') return prev(method, payload, signal);
      const sent = payload as { chat_id?: number | string; disable_notification?: boolean };
      const address = sent.chat_id === undefined ? null : String(sent.chat_id);
      const silence =
        address !== null &&
        sent.disable_notification === undefined &&
        (await this.isQuiet(address));
      const result = await prev(
        method,
        silence ? { ...payload, disable_notification: true } : payload,
        signal,
      );
      if (silence && result.ok) {
        const messageId = (result.result as { message_id: number }).message_id;
        this.#remember(`${address}/${messageId}`);
      }
      return result;
    };
  }

  /** Whether this message went out silently because of quiet hours. */
  wasSilent(address: string, messageId: number): boolean {
    return this.#silent.has(`${address}/${messageId}`);
  }

  #remember(key: string): void {
    const now = performance.now();
    for (const [old, at] of this.#silent) {
      if (now - at > REMEMBER_MS) this.#silent.delete(old);
    }
    this.#silent.set(key, now);
  }
}

/**
 * Answers to the person's own commands and presses keep their sound in quiet hours: they asked for
 * them. Installed per update, so it runs before the quiet transformer and makes the choice for it.
 */
export function ownAnswersRing(): MiddlewareFn<Context> {
  return async (ctx, next) => {
    ctx.api.config.use(async (prev, method, payload, signal) => {
      const own =
        method === 'sendMessage' &&
        (payload as { disable_notification?: boolean }).disable_notification === undefined;
      return prev(method, own ? { ...payload, disable_notification: false } : payload, signal);
    });
    await next();
  };
}

const QUIET_DATA = /^q:(60|180|m|off)$/;

export interface QuietCommandDeps {
  client: Client;
  links: LinkCache;
  clock: Clock;
}

/** What the state says, in the chat's language and time zone. */
export function quietStateText(language: Language, state: QuietState, now: Date): string {
  const texts = quietText(language);
  const time = (at: string) => endTime(language, state.timeZone, at, now.toISOString());
  if (state.quietUntil !== null) {
    const head = texts.quietUntil(time(state.quietUntil));
    return state.dangerRings ? `${head} ${texts.dangerRings}` : head;
  }
  return state.next === null
    ? texts.notQuiet
    : `${texts.notQuiet} ${texts.next(time(state.next.from), time(state.next.to))}`;
}

function quietRows(language: Language, state: QuietState): ButtonRow[] {
  const texts = quietText(language);
  const rows: ButtonRow[] = [
    [
      { text: texts.hourButton, data: 'q:60' },
      { text: texts.threeHoursButton, data: 'q:180' },
      { text: texts.morningButton, data: 'q:m' },
    ],
  ];
  if (state.until !== null) rows.push([{ text: texts.soundButton, data: 'q:off' }]);
  return rows;
}

function markup(rows: ButtonRow[]) {
  return {
    inline_keyboard: rows.map((row) =>
      row.map((button) => ({ text: button.text, callback_data: button.data })),
    ),
  };
}

/**
 * `/quiet` in a private chat shows the person's quiet hours with buttons for "do not disturb": one
 * hour, three hours, until morning, and "Turn the sound back on" while one is set. A press sets it
 * for the chat's user and rewrites the message. A group gets a pointer to the private chat.
 */
export function addQuietCommand(bot: Bot, deps: QuietCommandDeps): void {
  const path = (address: string) => ({ params: { path: { channel: 'telegram', address } } });

  bot.command('quiet', async (ctx) => {
    const fallback = languageOf(ctx.from?.language_code);
    if (ctx.chat.type !== 'private') {
      const link = await deps.links.get(String(ctx.chat.id)).catch(() => null);
      return ctx.reply(quietText(link?.language ?? fallback).personal);
    }
    const address = String(ctx.chat.id);
    const link = await deps.links.get(address);
    const { data } = await deps.client.GET(
      '/api/channel-links/{channel}/{address}/quiet-until',
      path(address),
    );
    if (link === null || data === undefined) return ctx.reply(quietText(fallback).failed);
    return ctx.reply(quietStateText(link.language, data, deps.clock.now()), {
      reply_markup: markup(quietRows(link.language, data)),
    });
  });

  bot.callbackQuery(QUIET_DATA, async (ctx) => {
    const address = String(ctx.chat?.id ?? '');
    const link = await deps.links.get(address).catch(() => null);
    const language = link?.language ?? languageOf(ctx.from.language_code);
    if (link === null || link.chatKind !== 'private') {
      await ctx.answerCallbackQuery({ text: quietText(language).personal, show_alert: true });
      return;
    }
    const choice = ctx.match[1];
    const now = deps.clock.now();
    const body =
      choice === 'm'
        ? { morning: true as const }
        : {
            until:
              choice === 'off'
                ? null
                : new Date(now.getTime() + Number(choice) * 60_000).toISOString(),
          };
    const { data } = await deps.client.PUT('/api/channel-links/{channel}/{address}/quiet-until', {
      ...path(address),
      body,
    });
    if (data === undefined) {
      await ctx.answerCallbackQuery({ text: quietText(language).failed, show_alert: true });
      return;
    }
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(quietStateText(language, data, now), {
      reply_markup: markup(quietRows(language, data)),
    });
    deps.links.invalidate();
  });
}
