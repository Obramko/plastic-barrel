import { type Clock, systemClock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import type { Bot, Context } from 'grammy';
import type { ButtonRow } from './clear-buttons.ts';
import type { LinkCache, TelegramLink } from './links.ts';
import { endTime, type Language, languageOf, text } from './messages.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type Decision =
  paths['/api/scheduler/decisions']['get']['responses'][200]['content']['application/json']['decisions'][number];

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * A press of a confirmation button: `pb:cs:<printer id>:o` confirms this time only,
 * `pb:cs:<printer id>:s` also saves the filament compatibility. 46 bytes, within Telegram's 64.
 */
export const CONFIRM_DATA = new RegExp(`^pb:cs:(${ID}):([os])$`);
export const confirmButtonData = (printerId: string, save: boolean): string =>
  `pb:cs:${printerId}:${save ? 's' : 'o'}`;

export interface StartConfirmationDeps {
  client: Client;
  links: LinkCache;
  /** The web app's address, for a link to each printer's page; none without it. */
  webUrl?: string;
  clock?: Clock;
  onError?: (error: unknown) => void;
}

/** A start that waits for a person and has none yet. */
function waits(decision: Decision): boolean {
  return (
    decision.kind === 'start' &&
    decision.start !== null &&
    decision.start.awaitsConfirmation &&
    decision.start.confirmation === null
  );
}

/** Why a start waits, one phrase per reason, in the chat's language. */
function reasonsOf(language: Language, decision: Decision): string[] {
  const texts = text(language);
  const start = decision.start;
  if (start === null) return [];
  return start.confirmationReasons.map((reason) => {
    if (reason === 'block') return texts.confirmBlock;
    if (reason === 'pause_change') return texts.confirmPauseChange;
    if (reason === 'spool_first') return texts.confirmSpoolFirst;
    const spool = start.loadedSpool;
    return texts.confirmUnmapped(
      start.unmappedSlots.map((slot) => slot.filamentProfileName),
      spool === null
        ? texts.confirmNoSpool
        : texts.confirmSpool(spool.material, spool.colour, spool.spoolId),
    );
  });
}

/**
 * The bot's side of start confirmation (M3 plan Task 7.6). `/confirm` lists the starts the
 * scheduler reserved that wait for a person, with why and a link to each printer's page, and a
 * button for each; `/confirm <printer>` confirms that printer's start for this print only. A start
 * waiting because its filament profile is linked to no filament gets two buttons: "This time
 * only" and, for a user with `filaments.map`, "Save this compatibility".
 *
 * Buttons follow the chat user's permissions: a chat whose user lacks `printers.operate` sees the
 * list without buttons. A press in a group acts for the person who pressed, through their own
 * private chat with the bot, and the core checks their permissions again.
 */
export function addStartConfirmation(bot: Bot, deps: StartConfirmationDeps): void {
  const clock = deps.clock ?? systemClock;

  /** The chat's link and the person behind the message: the chat itself, or in a group the sender's private link. */
  async function people(
    ctx: Context,
  ): Promise<{ chat: TelegramLink | null; sender: TelegramLink | null }> {
    const chat = await deps.links.get(String(ctx.chat?.id ?? ''));
    if (chat === null) return { chat, sender: null };
    if (ctx.chat?.type === 'private') return { chat, sender: chat };
    const sender = await deps.links.get(String(ctx.from?.id ?? ''));
    return { chat, sender: sender?.chatKind === 'private' ? sender : null };
  }

  /** Asks the core to confirm, for the sender; the answer says how it went. */
  async function confirm(
    sender: TelegramLink,
    printerId: string,
    save: boolean,
  ): Promise<{ ok: boolean; status: number; code: string | undefined }> {
    try {
      const { response, error } = await deps.client.POST(
        '/api/channel-links/{channel}/{address}/printers/{printerId}/start-confirmation',
        {
          params: { path: { channel: 'telegram', address: sender.address, printerId } },
          body: { saveCompatibility: save },
        },
      );
      return { ok: response.ok, status: response.status, code: error?.code };
    } catch (error) {
      deps.onError?.(error);
      return { ok: false, status: 0, code: undefined };
    }
  }

  /** What the bot says when the core refused a confirmation. */
  function refusal(
    language: Language,
    answer: { status: number; code: string | undefined },
    save: boolean,
    sender: TelegramLink,
  ): string {
    const texts = text(language);
    if (answer.status === 403) {
      return save && sender.permissions.includes('printers.operate')
        ? texts.cannotMap
        : texts.cannotConfirm;
    }
    if (answer.code === 'link_not_found') return texts.notLinked;
    if (answer.code === 'printer_not_found') return texts.printerGone;
    if (answer.code === 'nothing_to_confirm') return texts.nothingToConfirmAnswer;
    return texts.apiDown;
  }

  /** The list of waiting starts and its buttons, for a reader with `sender`'s permissions. */
  function listOf(
    language: Language,
    timeZone: string,
    sender: TelegramLink,
    waiting: Array<{ name: string; decision: Decision }>,
    shadow: boolean,
  ): { message: string; rows: ButtonRow[] } {
    const texts = text(language);
    const now = clock.now().toISOString();
    const lines: string[] = [texts.confirmHeader];
    const rows: ButtonRow[] = [];
    const mayConfirm = sender.permissions.includes('printers.operate');
    const mayMap = sender.permissions.includes('filaments.map');
    for (const { name, decision } of waiting) {
      const start = decision.start;
      if (start === null) continue;
      const heat = texts.atTime(endTime(language, timeZone, String(start.plate.heatAt), now));
      lines.push(texts.confirmLine(name, start.plate.plateName ?? '?', heat));
      for (const reason of reasonsOf(language, decision)) lines.push(`  · ${reason}`);
      if (deps.webUrl !== undefined) lines.push(`  ${deps.webUrl}/printers/${decision.printerId}`);
      if (!mayConfirm) continue;
      const label = (button: string) => texts.printerButton(name, button);
      if (start.confirmationReasons.includes('filament_unmapped')) {
        rows.push([
          {
            text: label(texts.confirmOnceButton),
            data: confirmButtonData(decision.printerId, false),
          },
          ...(mayMap
            ? [
                {
                  text: label(texts.confirmSaveButton),
                  data: confirmButtonData(decision.printerId, true),
                },
              ]
            : []),
        ]);
      } else {
        rows.push([
          { text: label(texts.confirmButton), data: confirmButtonData(decision.printerId, false) },
        ]);
      }
    }
    if (shadow) lines.push(texts.confirmShadow);
    return { message: lines.join('\n'), rows };
  }

  bot.command('confirm', async (ctx) => {
    const { chat, sender } = await people(ctx);
    if (chat === null) {
      return ctx.reply(text(languageOf(ctx.from?.language_code)).help);
    }
    const texts = text(chat.language);
    if (sender === null) return ctx.reply(texts.linkYourOwnChat);
    if (!sender.permissions.includes('printers.view')) return ctx.reply(texts.noPrinters);
    const [printers, decisions] = await Promise.all([
      deps.client.GET('/api/printers'),
      deps.client.GET('/api/scheduler/decisions'),
    ]);
    if (printers.data === undefined || decisions.data === undefined) {
      return ctx.reply(texts.apiDown);
    }
    const names = new Map(printers.data.map((printer) => [printer.id, printer.name]));
    const asked = ctx.match.trim();
    if (asked !== '') {
      const printer = printers.data.find(
        (candidate) => candidate.name.toLocaleLowerCase() === asked.toLocaleLowerCase(),
      );
      if (printer === undefined) {
        const all = printers.data.map((candidate) => candidate.name).sort();
        return ctx.reply(texts.unknownPrinter(asked, all));
      }
      if (!sender.permissions.includes('printers.operate')) return ctx.reply(texts.cannotConfirm);
      const answer = await confirm(sender, printer.id, false);
      if (answer.ok) return ctx.reply(texts.confirmedNamed(printer.name));
      if (answer.code === 'nothing_to_confirm')
        return ctx.reply(texts.nothingToConfirm(printer.name));
      return ctx.reply(refusal(chat.language, answer, false, sender));
    }
    const waiting = decisions.data.decisions
      .filter(waits)
      .map((decision) => ({ name: names.get(decision.printerId) ?? '?', decision }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (waiting.length === 0) return ctx.reply(texts.confirmNone);
    const { message, rows } = listOf(
      chat.language,
      chat.timeZone,
      sender,
      waiting,
      decisions.data.mode === 'shadow',
    );
    return ctx.reply(message, {
      link_preview_options: { is_disabled: true },
      ...(rows.length === 0
        ? {}
        : {
            reply_markup: {
              inline_keyboard: rows.map((row) =>
                row.map((button) => ({ text: button.text, callback_data: button.data })),
              ),
            },
          }),
    });
  });

  bot.callbackQuery(CONFIRM_DATA, async (ctx) => {
    const printerId = ctx.match[1] as string;
    const save = ctx.match[2] === 's';
    const { chat, sender } = await people(ctx);
    if (chat === null) return ctx.answerCallbackQuery();
    if (sender === null) {
      return ctx.answerCallbackQuery({
        text: text(chat.language).linkYourOwnChat,
        show_alert: true,
      });
    }
    const texts = text(sender.language);
    if (!sender.permissions.includes('printers.operate')) {
      return ctx.answerCallbackQuery({ text: texts.cannotConfirm });
    }
    if (save && !sender.permissions.includes('filaments.map')) {
      return ctx.answerCallbackQuery({ text: texts.cannotMap });
    }
    const answer = await confirm(sender, printerId, save);
    if (!answer.ok) {
      return ctx.answerCallbackQuery({ text: refusal(sender.language, answer, save, sender) });
    }
    await ctx.answerCallbackQuery({
      text: save ? texts.confirmedSavedAnswer : texts.confirmedAnswer,
    });
    // The printer is done with; the other printers keep their buttons.
    const keyboard = ctx.callbackQuery.message?.reply_markup?.inline_keyboard ?? [];
    const kept = keyboard.filter(
      (row) =>
        !row.some(
          (button) => 'callback_data' in button && button.callback_data?.includes(printerId),
        ),
    );
    await ctx
      .editMessageReplyMarkup({ reply_markup: { inline_keyboard: kept } })
      .catch((error: unknown) => deps.onError?.(error));
  });
}
