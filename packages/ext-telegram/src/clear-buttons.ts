import {
  type Answer,
  AUTO_DATA,
  type ButtonRow,
  CLEAR_DATA,
  type ControlHost,
  controlPressOf,
  controlRows,
  type Done,
  doneNote,
  MAX_STEPPER_PARTS,
  type NotifierOptions,
  pressControl,
  rejectableParts,
  SPOOL_DATA,
  SPOOL_KEPT_DATA,
  STEP_DATA,
  STEPPER_DATA,
  STEPPER_MS,
  type StepperPart,
  SWITCH_OFF_DATA,
  stepperRows,
  text,
} from '@plastic-barrel/channel-kit';
import { type Clock, systemClock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot, Context } from 'grammy';
import type { LinkCache, TelegramLink } from './links.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** A Bot API refusal for too many requests says how long to wait. */
export function retryAfterS(error: unknown): number | null {
  const candidate = error as { error_code?: number; parameters?: { retry_after?: number } };
  return candidate?.error_code === 429 ? (candidate.parameters?.retry_after ?? 1) : null;
}

/**
 * `send` and `edit` of the notifier through a grammY bot, with the rows as an inline keyboard, and
 * the wait the Bot API asks for after a rate limit.
 */
export function notifierOutbox(
  api: Bot['api'],
): Pick<NotifierOptions, 'send' | 'edit' | 'retryAfterS'> {
  const markup = (rows: ButtonRow[] | undefined) =>
    rows === undefined || rows.length === 0
      ? {}
      : {
          reply_markup: {
            inline_keyboard: rows.map((row) =>
              row.map((button) => ({ text: button.text, callback_data: button.data })),
            ),
          },
        };
  return {
    // A message that must ring through quiet hours says so, and one for the dispatcher without a
    // sound says that; otherwise quiet hours decide.
    send: (address, message, rows, ring, silent) =>
      api.sendMessage(address, message, {
        ...markup(rows),
        ...(ring === true ? { disable_notification: false } : {}),
        ...(silent === true && ring !== true ? { disable_notification: true } : {}),
      }),
    // An edit without a keyboard takes the old one off, which is what an empty `rows` means.
    edit: (address, messageId, message, rows) =>
      api.editMessageText(address, messageId, message, markup(rows)),
    retryAfterS,
  };
}

export interface ClearButtonsDeps {
  client: Client;
  links: LinkCache;
  buttons?: ControlHost | undefined;
  /** Tells how long the rejects stepper's counts have been kept; the system clock by default. */
  clock?: Clock | undefined;
  onError?: ((error: unknown) => void) | undefined;
}

/**
 * The buttons under "print finished" and under a runout notification (spec M2c 7). A press acts as
 * the person who pressed: in a private chat that is the chat's user, in a group the person whose
 * own private chat with the bot is linked (a private chat's id is the Telegram user id). Someone
 * unlinked gets a refusal and nothing changes; someone without the permission gets the core's
 * refusal. After a clear or a spool change the buttons go, on every copy of the notification, and
 * the line says who did what. Messages the bot forgot (after a restart) get the note appended and
 * lose their whole keyboard.
 */
export function addClearButtons(bot: Bot, deps: ClearButtonsDeps): void {
  const clock = deps.clock ?? systemClock;
  /** The counts of open steppers, by chat, message and run; each lives an hour after its last press. */
  const steppers = new Map<string, { parts: StepperPart[]; expires: number }>();
  const stepperKey = (ctx: Context, runId: string) =>
    `${ctx.chat?.id}/${ctx.callbackQuery?.message?.message_id}/${runId}`;
  const remembered = (key: string) => {
    const now = clock.now().getTime();
    for (const [other, stepper] of steppers) if (stepper.expires <= now) steppers.delete(other);
    return steppers.get(key);
  };

  /** The chat and the person who pressed, or null once the press is refused. */
  async function whoPressed(
    ctx: Context,
  ): Promise<{ chat: TelegramLink; sender: TelegramLink } | null> {
    const chat = await deps.links.get(String(ctx.chat?.id ?? ''));
    if (chat === null) {
      await ctx.answerCallbackQuery();
      return null;
    }
    const sender =
      ctx.chat?.type === 'private' ? chat : await deps.links.byActor(String(ctx.from?.id ?? ''));
    if (sender === null || sender.chatKind !== 'private') {
      await ctx.answerCallbackQuery({
        text: text(chat.language).linkYourOwnChat,
        show_alert: true,
      });
      return null;
    }
    return { chat, sender };
  }

  /** Takes the buttons off after a press: through the notifier, else from the message itself. */
  async function finish(ctx: Context, chat: TelegramLink, id: string, done: Done): Promise<void> {
    const message = ctx.callbackQuery?.message;
    if (message === undefined) return;
    if (await deps.buttons?.finish(chat.address, message.message_id, id, done)) return;
    if (!('text' in message) || message.text === undefined) return;
    await ctx.editMessageText(
      `${message.text}\n✓ ${doneNote(chat.language, done.what, done.who, done.count)}`,
    );
  }

  async function _call(request: () => Promise<Answer>): Promise<Answer> {
    try {
      return await request();
    } catch (error) {
      // plastic-barrel cannot be reached; the person still gets an answer, not a spinner.
      deps.onError?.(error);
      return { ok: false, status: 0, code: undefined };
    }
  }

  /**
   * Opens the stepper for a run from the run's own numbers (parts, what the plate made, what the
   * printer skipped), remembers its counts and shows it in place of the plate's buttons. The
   * press is answered here: with "already cleared" when the run no longer waits.
   */
  async function openStepper(
    ctx: Context,
    chat: TelegramLink,
    sender: TelegramLink,
    runId: string,
  ): Promise<void> {
    const texts = text(sender.language);
    const found = await rejectableParts(deps.client, runId, chat, sender, deps.onError);
    if ('notice' in found) {
      await ctx.answerCallbackQuery({ text: found.notice });
      return;
    }
    const parts = found.parts;
    if (parts.length > MAX_STEPPER_PARTS) {
      // Too many for a keyboard: the two answers stay, the numbers are entered in the app.
      await ctx.answerCallbackQuery({ text: texts.tooManyParts });
      await showRows(ctx, chat, runId, stepperRows(chat.language, runId, []));
      return;
    }
    steppers.set(stepperKey(ctx, runId), {
      parts,
      expires: clock.now().getTime() + STEPPER_MS,
    });
    await ctx.answerCallbackQuery();
    await showRows(ctx, chat, runId, stepperRows(chat.language, runId, parts));
  }

  /** Shows rows in place of a plate's buttons: through the notifier, else as the message's whole keyboard. */
  async function showRows(
    ctx: Context,
    chat: TelegramLink,
    runId: string,
    rows: ButtonRow[] | null,
    sender?: TelegramLink,
  ): Promise<void> {
    const message = ctx.callbackQuery?.message;
    if (message === undefined) return;
    if (await deps.buttons?.show(chat.address, message.message_id, runId, rows)) return;
    // The message is forgotten, so these rows replace its whole keyboard.
    const shown =
      rows ??
      controlRows(
        chat.language,
        {
          kind: 'clear',
          id: runId,
          eventId: '',
          printerName: '',
          repeat: sender?.permissions.includes('prints.start') ?? false,
          open: null,
        },
        false,
      );
    await ctx.editMessageReplyMarkup({
      reply_markup: {
        inline_keyboard: shown.map((row) =>
          row.map((button) => ({ text: button.text, callback_data: button.data })),
        ),
      },
    });
  }

  bot.callbackQuery(STEP_DATA, async (ctx) => {
    const runId = ctx.match[1] as string;
    const index = Number(ctx.match[2]);
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    const texts = text(sender.language);
    if (!sender.permissions.includes('prints.reject')) {
      return ctx.answerCallbackQuery({ text: texts.cannotReject });
    }
    const stepper = remembered(stepperKey(ctx, runId));
    // After an hour or a restart the counts are gone: open the stepper again from the run.
    if (stepper === undefined) return openStepper(ctx, chat, sender, runId);
    const part = stepper.parts[index];
    if (part === undefined) return ctx.answerCallbackQuery();
    const next = Math.min(
      part.max,
      Math.max(part.min, part.count + (ctx.match[3] === '+' ? 1 : -1)),
    );
    stepper.expires = clock.now().getTime() + STEPPER_MS;
    await ctx.answerCallbackQuery();
    if (next === part.count) return;
    part.count = next;
    await showRows(ctx, chat, runId, stepperRows(chat.language, runId, stepper.parts));
  });

  bot.callbackQuery(STEPPER_DATA, async (ctx) => {
    const action = ctx.match[1] as 'd' | 'b' | 'n';
    const runId = ctx.match[2] as string;
    if (action === 'n') return ctx.answerCallbackQuery();
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    const texts = text(sender.language);
    const key = stepperKey(ctx, runId);
    if (action === 'b') {
      steppers.delete(key);
      await ctx.answerCallbackQuery();
      await showRows(ctx, chat, runId, null, sender);
      return;
    }
    if (!sender.permissions.includes('prints.reject')) {
      return ctx.answerCallbackQuery({ text: texts.cannotReject });
    }
    const stepper = remembered(key);
    if (stepper === undefined) return openStepper(ctx, chat, sender, runId);
    const rejects = Object.fromEntries(stepper.parts.map((part) => [part.id, part.count]));
    const result = await pressControl(
      deps.client,
      'telegram',
      chat,
      sender,
      { kind: 'rejects', runId, rejects },
      deps.onError,
    );
    if (!result.ok) return ctx.answerCallbackQuery({ text: result.notice });
    steppers.delete(key);
    await ctx.answerCallbackQuery({ text: result.notice });
    if (result.done !== undefined) await finish(ctx, chat, runId, result.done.done);
  });

  // "Rejects…" opens the stepper for anyone who may operate: Some rejected needs no number. The
  // stepper's own buttons and All rejected are refused without prints.reject.
  bot.callbackQuery(CLEAR_DATA, async (ctx, next) => {
    if (ctx.match[1] !== 'x') return next();
    const runId = ctx.match[2] as string;
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    if (!sender.permissions.includes('printers.operate')) {
      return ctx.answerCallbackQuery({ text: text(sender.language).cannotOperate });
    }
    await openStepper(ctx, chat, sender, runId);
  });

  // Every other button under a notification acts at once, as in every channel.
  for (const pattern of [CLEAR_DATA, SPOOL_DATA, SPOOL_KEPT_DATA, SWITCH_OFF_DATA, AUTO_DATA]) {
    bot.callbackQuery(pattern, async (ctx) => {
      const press = controlPressOf(ctx.callbackQuery.data);
      if (press === null) return ctx.answerCallbackQuery();
      const pressed = await whoPressed(ctx);
      if (pressed === null) return;
      const { chat, sender } = pressed;
      const result = await pressControl(deps.client, 'telegram', chat, sender, press, deps.onError);
      await ctx.answerCallbackQuery({ text: result.notice });
      if (result.done !== undefined) await finish(ctx, chat, result.done.id, result.done.done);
    });
  }
}
