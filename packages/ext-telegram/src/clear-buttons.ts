import {
  AUTO_DATA,
  BED_EMPTY_DATA,
  type ButtonRow,
  CLEAR_DATA,
  type ControlHost,
  controlPressOf,
  controlRows,
  DETAILS_DATA,
  type Done,
  doneNote,
  EXPLAIN_DATA,
  explanationText,
  type NotifierOptions,
  pressControl,
  pressParams,
  REPAIR_DATA,
  REPAIR_OPEN_DATA,
  REPAIR_REASONS,
  rejectableParts,
  repairRows,
  SPOOL_DATA,
  SPOOL_KEPT_DATA,
  STEP_DATA,
  STEPPER_DATA,
  STEPPER_MS,
  type StepperMode,
  type StepperPart,
  SWITCH_OFF_DATA,
  stepperRows,
  TYPE_DATA,
  text,
} from '@plastic-barrel/channel-kit';
import { type Clock, systemClock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { type Bot, type Context, InputFile } from 'grammy';
import { inlineButton } from './keyboard.ts';
import type { LinkCache, TelegramLink } from './links.ts';
import type { MessageSubjects } from './questions.ts';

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
): Pick<NotifierOptions, 'send' | 'edit' | 'remove' | 'retryAfterS'> {
  const markup = (rows: ButtonRow[] | undefined) =>
    rows === undefined || rows.length === 0
      ? {}
      : {
          reply_markup: {
            inline_keyboard: rows.map((row) => row.map(inlineButton)),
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
    remove: (address, messageId) => api.deleteMessage(address, messageId),
    retryAfterS,
  };
}

/**
 * `picture` of the notifier: the camera picture a start is held for, as a silent reply to its
 * message. `picture` takes it from the farm's server by its path.
 */
export function bedPictureOutbox(
  api: Bot['api'],
  picture: (path: string) => Promise<Uint8Array>,
): NonNullable<NotifierOptions['picture']> {
  return async (address, messageId, { printerId }) => {
    if (printerId === null) return null;
    const photo = await picture(`/api/printers/${printerId}/bed-check/picture`);
    return api.sendPhoto(address, new InputFile(photo, 'bed.jpg'), {
      reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
      disable_notification: true,
    });
  };
}

/** The rejects of one run being counted under one message, part by part. */
interface Stepper {
  parts: StepperPart[];
  mode: StepperMode;
  /** The part asked now. */
  index: number;
  messageId: number;
  /** What the message said when the count opened, for a note when the notifier forgot it. */
  text: string | undefined;
  expires: number;
}

/** A prompt that asks one person for a typed count of one part. */
interface Prompt {
  /** The stepper it answers. */
  key: string;
  runId: string;
  index: number;
  /** Who pressed the pencil: only their reply counts. */
  fromId: number;
  chat: TelegramLink;
  sender: TelegramLink;
  expires: number;
}

/**
 * "Repair, all rejected" open under one message for one run (clear-to-repair spec 6.4): the reasons
 * ticked, by place in `REPAIR_REASONS`, and the note of "Other" once the person typed it.
 */
interface RepairAsk {
  messageId: number;
  text: string | undefined;
  /** The printer the run printed on, for the question about the note. */
  printerName: string;
  ticked: Set<number>;
  note: string | null;
  /** The person asked for the note of "Other", until they answer; null when nobody is asked. */
  noteFrom: number | null;
  expires: number;
}

export interface ClearButtonsDeps {
  /** What the bot's messages are about, which an explanation takes over from its message. */
  subjects: MessageSubjects;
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
  /**
   * The rejects being counted, by chat, message and run (owner, 02.12): the parts, the one asked
   * now, and what the message showed, for a message the notifier forgot. Each lives an hour after
   * its last answer.
   */
  const steppers = new Map<string, Stepper>();
  /** The prompts that ask for a typed count, by chat and prompt message. */
  const prompts = new Map<string, Prompt>();
  /** The reasons of "Repair, all rejected" being ticked, by chat and run. */
  const repairs = new Map<string, RepairAsk>();
  const repairKey = (chatId: number | undefined, runId: string) => `${chatId}/${runId}`;
  const stepperKey = (chatId: number | undefined, messageId: number | undefined, runId: string) =>
    `${chatId}/${messageId}/${runId}`;
  const pressedKey = (ctx: Context, runId: string) =>
    stepperKey(ctx.chat?.id, ctx.callbackQuery?.message?.message_id, runId);
  const remembered = (key: string) => {
    const now = clock.now().getTime();
    for (const [other, stepper] of steppers) if (stepper.expires <= now) steppers.delete(other);
    for (const [other, prompt] of prompts) if (prompt.expires <= now) prompts.delete(other);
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

  /**
   * Takes the buttons off after a press: through the notifier, else from the message itself, with
   * the note appended to its text when the text is known.
   */
  async function finishAt(
    chat: TelegramLink,
    messageId: number,
    shownText: string | undefined,
    id: string,
    done: Done,
  ): Promise<void> {
    if (await deps.buttons?.finish(chat.address, messageId, id, done)) return;
    if (shownText === undefined) {
      await bot.api.editMessageReplyMarkup(chat.address, messageId, {
        reply_markup: { inline_keyboard: [] },
      });
      return;
    }
    await bot.api.editMessageText(
      chat.address,
      messageId,
      `${shownText}\n✓ ${doneNote(chat.language, done.what, done.who, done.count)}`,
    );
  }

  async function finish(ctx: Context, chat: TelegramLink, id: string, done: Done): Promise<void> {
    const message = ctx.callbackQuery?.message;
    if (message === undefined) return;
    const shownText = 'text' in message ? message.text : undefined;
    await finishAt(chat, message.message_id, shownText, id, done);
  }

  /**
   * Shows rows in place of a plate's buttons: through the notifier, else as the message's whole
   * keyboard. Null shows the plate's own buttons again: "Cleared" and the rest for a plate that
   * waits (`clearing`), "Rejects…" for a run cleared already.
   */
  async function showRowsAt(
    chat: TelegramLink,
    messageId: number,
    runId: string,
    rows: ButtonRow[] | null,
    clearing: boolean,
    sender?: TelegramLink,
  ): Promise<void> {
    if (await deps.buttons?.show(chat.address, messageId, runId, rows)) return;
    const shown =
      rows ??
      controlRows(
        chat.language,
        {
          kind: clearing ? 'clear' : 'details',
          id: runId,
          eventId: '',
          printerName: '',
          repeat: sender?.permissions.includes('prints.start') ?? false,
          open: null,
        },
        false,
      );
    await bot.api.editMessageReplyMarkup(chat.address, messageId, {
      reply_markup: {
        inline_keyboard: shown.map((row) => row.map(inlineButton)),
      },
    });
  }

  /** Whether the pressed message offers a clear: then it is about a plate that waits. */
  const offersClear = (ctx: Context) =>
    (ctx.callbackQuery?.message?.reply_markup?.inline_keyboard ?? [])
      .flat()
      .some((button) => 'callback_data' in button && CLEAR_DATA.test(button.callback_data ?? ''));

  const rowsOf = (chat: TelegramLink, runId: string, stepper: Stepper) =>
    stepperRows(chat.language, runId, stepper.parts, stepper.mode, stepper.index);

  /**
   * Opens the count for a run from the run's own numbers (parts, what the plate made, what the
   * printer skipped, the rejects it has), remembers it and asks for the first part in place of the
   * buttons. `asked` is what the pressed button was for: the clear of the plate, the numbers a run
   * cleared with "Some rejected" waits for, or `either` for a button that does not say. The press
   * is answered here: with "already cleared" or "already entered" when there is nothing to count.
   */
  async function openStepper(
    ctx: Context,
    chat: TelegramLink,
    sender: TelegramLink,
    runId: string,
    asked: StepperMode | 'either',
  ): Promise<void> {
    const message = ctx.callbackQuery?.message;
    if (message === undefined) return;
    const found = await rejectableParts(deps.client, runId, chat, sender, deps.onError, asked);
    if ('notice' in found) {
      await ctx.answerCallbackQuery({ text: found.notice });
      return;
    }
    const stepper: Stepper = {
      parts: found.parts,
      mode: found.mode,
      index: 0,
      messageId: message.message_id,
      text: 'text' in message ? message.text : undefined,
      expires: clock.now().getTime() + STEPPER_MS,
    };
    steppers.set(pressedKey(ctx, runId), stepper);
    await ctx.answerCallbackQuery();
    await showRowsAt(chat, message.message_id, runId, rowsOf(chat, runId, stepper), true);
  }

  /**
   * Gives the part asked now its count: the next part is asked, and after the last one the counts
   * go to the core, a clear of the plate or the numbers a cleared run waits for. Resolves to what
   * to tell the person, or null when there is nothing to tell.
   */
  async function give(
    chat: TelegramLink,
    sender: TelegramLink,
    key: string,
    runId: string,
    stepper: Stepper,
    count: number,
  ): Promise<string | null> {
    const part = stepper.parts[stepper.index];
    if (part === undefined) return null;
    part.count = count;
    stepper.expires = clock.now().getTime() + STEPPER_MS;
    if (stepper.index + 1 < stepper.parts.length) {
      stepper.index += 1;
      await showRowsAt(chat, stepper.messageId, runId, rowsOf(chat, runId, stepper), true);
      return null;
    }
    const rejects = Object.fromEntries(stepper.parts.map((one) => [one.id, one.count]));
    const result = await pressControl(
      deps.client,
      'telegram',
      chat,
      sender,
      { kind: stepper.mode === 'details' ? 'details' : 'rejects', runId, rejects },
      deps.onError,
    );
    if (!result.ok) return result.notice;
    steppers.delete(key);
    if (result.done !== undefined) {
      await finishAt(chat, stepper.messageId, stepper.text, runId, result.done.done);
    }
    return result.notice;
  }

  // A count pressed for the part asked now; an old button of another part shows the right one.
  bot.callbackQuery(STEP_DATA, async (ctx) => {
    const runId = ctx.match[1] as string;
    const index = Number(ctx.match[2]);
    const count = Number(ctx.match[3]);
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    if (!sender.permissions.includes('prints.reject')) {
      return ctx.answerCallbackQuery({ text: text(sender.language).cannotReject });
    }
    const key = pressedKey(ctx, runId);
    const stepper = remembered(key);
    // After an hour or a restart the counts are gone: ask again from the run.
    if (stepper === undefined) return openStepper(ctx, chat, sender, runId, 'either');
    const part = stepper.parts[stepper.index];
    if (index !== stepper.index || part === undefined || count < part.min || count > part.max) {
      await ctx.answerCallbackQuery();
      await showRowsAt(chat, stepper.messageId, runId, rowsOf(chat, runId, stepper), true);
      return;
    }
    const notice = await give(chat, sender, key, runId, stepper, count);
    await ctx.answerCallbackQuery(notice === null ? {} : { text: notice });
  });

  // The pencil asks for the count as a typed number, of the person who pressed it alone.
  bot.callbackQuery(TYPE_DATA, async (ctx) => {
    const runId = ctx.match[1] as string;
    const index = Number(ctx.match[2]);
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    if (!sender.permissions.includes('prints.reject')) {
      return ctx.answerCallbackQuery({ text: text(sender.language).cannotReject });
    }
    const key = pressedKey(ctx, runId);
    const stepper = remembered(key);
    if (stepper === undefined) return openStepper(ctx, chat, sender, runId, 'either');
    const part = stepper.parts[stepper.index];
    await ctx.answerCallbackQuery();
    if (index !== stepper.index || part === undefined || ctx.from === undefined) return;
    const texts = text(chat.language);
    const group = chat.chatKind === 'group';
    const who = ctx.from.first_name;
    // In a group the prompt names the person, so Telegram opens the reply for them alone.
    const sent = await bot.api.sendMessage(
      chat.address,
      group
        ? texts.typeCountFor(who, part.name, part.min, part.max)
        : texts.typeCount(part.name, part.min, part.max),
      {
        reply_parameters: { message_id: stepper.messageId, allow_sending_without_reply: true },
        reply_markup: { force_reply: true, selective: true },
        ...(group
          ? { entities: [{ type: 'text_mention', offset: 0, length: who.length, user: ctx.from }] }
          : {}),
      },
    );
    prompts.set(`${chat.address}/${sent.message_id}`, {
      key,
      runId,
      index,
      fromId: ctx.from.id,
      chat,
      sender,
      expires: clock.now().getTime() + STEPPER_MS,
    });
  });

  /**
   * Takes a typed count for the part asked now. A number out of range gets a plain answer and a
   * prompt for the same part, tied to the same person.
   */
  async function takeTyped(
    ctx: Context & { message: { text: string; message_id: number } },
    prompt: Prompt,
  ): Promise<void> {
    const texts = text(prompt.chat.language);
    const stepper = steppers.get(prompt.key);
    const part = stepper?.parts[stepper.index];
    if (stepper === undefined || part === undefined || stepper.index !== prompt.index) {
      await ctx.reply(texts.countExpired);
      return;
    }
    const typed = /^\s*(\d{1,4})\s*$/.exec(ctx.message.text);
    const count = typed === null ? Number.NaN : Number(typed[1]);
    if (!(count >= part.min && count <= part.max)) {
      const again = await ctx.reply(texts.countOutOfRange(part.min, part.max), {
        reply_parameters: { message_id: ctx.message.message_id },
        reply_markup: { force_reply: true, selective: true },
      });
      prompts.set(`${prompt.chat.address}/${again.message_id}`, {
        ...prompt,
        expires: clock.now().getTime() + STEPPER_MS,
      });
      return;
    }
    const notice = await give(prompt.chat, prompt.sender, prompt.key, prompt.runId, stepper, count);
    if (notice !== null) await ctx.reply(notice);
  }

  /**
   * A number typed as a reply to a message whose rejects are being counted, or to "say how many
   * parts were rejected": it answers that message's run, for the part asked now (owner, 02.12).
   * Null when the message counts nothing, so the text is someone else's to read.
   */
  async function promptOfMessage(
    ctx: Context & { message: { text: string } },
    address: string,
    messageId: number,
  ): Promise<Prompt | 'answered' | null> {
    if (!/^\s*\d{1,4}\s*$/.test(ctx.message.text) || ctx.from === undefined) return null;
    let key = [...steppers.keys()].find((one) => one.startsWith(`${address}/${messageId}/`));
    const runId = key?.split('/')[2] ?? deps.buttons?.detailsRunAt?.(address, messageId) ?? null;
    if (runId === null) return null;
    const chat = await deps.links.get(address);
    if (chat === null) return null;
    const sender =
      chat.chatKind === 'private' ? chat : await deps.links.byActor(String(ctx.from.id));
    if (sender === null || sender.chatKind !== 'private') {
      await ctx.reply(text(chat.language).linkYourOwnChat);
      return 'answered';
    }
    if (!sender.permissions.includes('prints.reject')) {
      await ctx.reply(text(sender.language).cannotReject);
      return 'answered';
    }
    if (key === undefined) {
      const found = await rejectableParts(
        deps.client,
        runId,
        chat,
        sender,
        deps.onError,
        'details',
      );
      if ('notice' in found) {
        await ctx.reply(found.notice);
        return 'answered';
      }
      key = stepperKey(ctx.chat?.id, messageId, runId);
      steppers.set(key, {
        parts: found.parts,
        mode: found.mode,
        index: 0,
        messageId,
        text: undefined,
        expires: clock.now().getTime() + STEPPER_MS,
      });
    }
    const stepper = steppers.get(key);
    if (stepper === undefined) return null;
    return {
      key,
      runId,
      index: stepper.index,
      fromId: ctx.from.id,
      chat,
      sender,
      expires: clock.now().getTime() + STEPPER_MS,
    };
  }

  // "Repair, all rejected" shows the reasons in place of the count; it needs prints.reject.
  bot.callbackQuery(REPAIR_OPEN_DATA, async (ctx) => {
    const runId = ctx.match[1] as string;
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    const message = ctx.callbackQuery.message;
    if (!sender.permissions.includes('prints.reject')) {
      return ctx.answerCallbackQuery({ text: text(sender.language).cannotReject });
    }
    await ctx.answerCallbackQuery();
    if (message === undefined) return;
    let printerName = '';
    try {
      const { data } = await deps.client.GET('/api/print-runs/{id}', {
        params: { path: { id: runId } },
      });
      printerName = data?.printerName ?? '';
    } catch (error) {
      deps.onError?.(error);
    }
    const ask: RepairAsk = {
      messageId: message.message_id,
      text: 'text' in message ? message.text : undefined,
      printerName,
      ticked: new Set(),
      note: null,
      noteFrom: null,
      expires: clock.now().getTime() + STEPPER_MS,
    };
    repairs.set(repairKey(ctx.chat?.id, runId), ask);
    await showRowsAt(
      chat,
      ask.messageId,
      runId,
      repairRows(chat.language, runId, ask.ticked),
      true,
    );
  });

  // A reason ticked or unticked, Done or Back. Ticking "Other" asks for a note in words.
  bot.callbackQuery(REPAIR_DATA, async (ctx) => {
    const action = ctx.match[1] as 't' | 'd' | 'b';
    const runId = ctx.match[2] as string;
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    const key = repairKey(ctx.chat?.id, runId);
    const ask = repairs.get(key);
    if (ask === undefined || ask.expires <= clock.now().getTime()) {
      repairs.delete(key);
      if (action === 'd' || action === 'b') {
        return openStepper(ctx, chat, sender, runId, 'clear');
      }
      return ctx.answerCallbackQuery({ text: text(sender.language).countExpired });
    }
    ask.expires = clock.now().getTime() + STEPPER_MS;
    if (action === 'b') {
      repairs.delete(key);
      return openStepper(ctx, chat, sender, runId, 'clear');
    }
    if (action === 't') {
      const index = Number(ctx.match[3]);
      if (REPAIR_REASONS[index] === undefined) return ctx.answerCallbackQuery();
      if (ask.ticked.has(index)) ask.ticked.delete(index);
      else ask.ticked.add(index);
      await ctx.answerCallbackQuery();
      await showRowsAt(
        chat,
        ask.messageId,
        runId,
        repairRows(chat.language, runId, ask.ticked),
        true,
      );
      const other = REPAIR_REASONS.indexOf('other');
      if (index === other && ask.ticked.has(other) && ctx.from !== undefined) {
        ask.noteFrom = ctx.from.id;
        await bot.api.sendMessage(chat.address, text(chat.language).repairNoteAsk(ask.printerName));
      }
      return;
    }
    const reasons = REPAIR_REASONS.filter((_, index) => ask.ticked.has(index));
    const result = await pressControl(
      deps.client,
      'telegram',
      chat,
      sender,
      { kind: 'repair', runId, reasons, note: reasons.includes('other') ? ask.note : null },
      deps.onError,
    );
    await ctx.answerCallbackQuery({ text: result.notice });
    if (!result.ok) return;
    repairs.delete(key);
    if (result.done !== undefined) {
      await finishAt(chat, ask.messageId, ask.text, runId, result.done.done);
    }
  });

  // The note of "Other": the next text of the person who ticked it, in that chat.
  bot.on('message:text', async (ctx, next) => {
    const prefix = `${ctx.chat.id}/`;
    const found = [...repairs].find(
      ([key, ask]) => key.startsWith(prefix) && ask.noteFrom === ctx.from.id,
    );
    if (found === undefined || ctx.message.text.startsWith('/')) return next();
    const [, ask] = found;
    ask.noteFrom = null;
    ask.note = ctx.message.text.trim().slice(0, 200);
    const chat = await deps.links.get(String(ctx.chat.id));
    await ctx.reply(text(chat?.language ?? 'en').repairNoteTaken);
  });

  // A typed count: a reply to the pencil's prompt, or in a private chat the next message after it,
  // or a number typed as a reply to the message itself.
  bot.on('message:text', async (ctx, next) => {
    const address = String(ctx.chat.id);
    const replyTo = ctx.message.reply_to_message?.message_id;
    remembered('');
    let promptKey: string | undefined;
    if (replyTo !== undefined) {
      if (prompts.has(`${address}/${replyTo}`)) promptKey = `${address}/${replyTo}`;
    } else {
      for (const [key, prompt] of prompts) {
        if (key.startsWith(`${address}/`) && prompt.fromId === ctx.from.id) promptKey = key;
      }
    }
    const prompt = promptKey === undefined ? undefined : prompts.get(promptKey);
    if (promptKey === undefined || prompt === undefined) {
      if (replyTo === undefined) return next();
      const asked = await promptOfMessage(ctx, address, replyTo);
      if (asked === null) return next();
      if (asked !== 'answered') await takeTyped(ctx, asked);
      return;
    }
    // An answer meant for someone else's prompt is not theirs to give.
    if (prompt.fromId !== ctx.from.id) return;
    prompts.delete(promptKey);
    if (ctx.message.text.startsWith('/')) return next();
    await takeTyped(ctx, prompt);
  });

  // Back asks for the part before, and from the first part shows the plate's own buttons again.
  bot.callbackQuery(STEPPER_DATA, async (ctx) => {
    const action = ctx.match[1] as 'd' | 'b' | 'n' | 'e';
    const runId = ctx.match[2] as string;
    if (action === 'n') return ctx.answerCallbackQuery();
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    const key = pressedKey(ctx, runId);
    const stepper = remembered(key);
    const messageId = ctx.callbackQuery.message?.message_id;
    if (messageId === undefined) return ctx.answerCallbackQuery();
    if (action === 'b') {
      await ctx.answerCallbackQuery();
      if (stepper !== undefined && stepper.index > 0) {
        stepper.index -= 1;
        stepper.expires = clock.now().getTime() + STEPPER_MS;
        await showRowsAt(chat, messageId, runId, rowsOf(chat, runId, stepper), true);
        return;
      }
      steppers.delete(key);
      const clearing = stepper === undefined ? offersClear(ctx) : stepper.mode === 'clear';
      await showRowsAt(chat, messageId, runId, null, clearing, sender);
      return;
    }
    // Done of the stepper before the count by numbers: ask again from the run.
    if (!sender.permissions.includes('prints.reject')) {
      return ctx.answerCallbackQuery({ text: text(sender.language).cannotReject });
    }
    await openStepper(ctx, chat, sender, runId, action === 'e' ? 'details' : 'clear');
  });

  // "Rejects…" opens the count for anyone who may operate: Some rejected needs no number. The
  // counts and All rejected are refused without prints.reject.
  bot.callbackQuery(CLEAR_DATA, async (ctx, next) => {
    if (ctx.match[1] !== 'x') return next();
    const runId = ctx.match[2] as string;
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    if (!sender.permissions.includes('printers.operate')) {
      return ctx.answerCallbackQuery({ text: text(sender.language).cannotOperate });
    }
    await openStepper(ctx, chat, sender, runId, 'clear');
  });

  // "Rejects…" under "say how many parts were rejected" opens the count for the run that waits:
  // only numbers are left to give, so it takes prints.reject.
  bot.callbackQuery(DETAILS_DATA, async (ctx) => {
    const runId = ctx.match[1] as string;
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    if (!sender.permissions.includes('prints.reject')) {
      return ctx.answerCallbackQuery({ text: text(sender.language).cannotReject });
    }
    await openStepper(ctx, chat, sender, runId, 'details');
  });

  // "Explain" answers in reply to the message and leaves the button, so another person may press it.
  bot.callbackQuery(EXPLAIN_DATA, async (ctx) => {
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    const texts = text(sender.language);
    const { path, query } = pressParams('telegram', chat, sender, { id: ctx.match[1] as string });
    const { data, error, response } = await deps.client
      .GET('/api/channel-links/{channel}/{address}/notifications/{id}/explanation', {
        params: { path, query: { ...query, language: chat.language } },
      })
      .catch((failure: unknown) => {
        deps.onError?.(failure);
        return { data: undefined, error: undefined, response: undefined };
      });
    if (data === undefined) {
      const refusal =
        response?.status === 403
          ? texts.mayNotDoThat
          : error?.code === 'not_explained'
            ? texts.stopGone
            : error?.code === 'link_not_found'
              ? texts.notLinked
              : texts.apiDown;
      return ctx.answerCallbackQuery({ text: refusal });
    }
    await ctx.answerCallbackQuery();
    const messageId = ctx.callbackQuery.message?.message_id;
    // Through the update's own context, so the record knows the answer.
    const sent = await ctx.reply(explanationText(chat.language, data), {
      ...(messageId === undefined
        ? {}
        : { reply_parameters: { message_id: messageId, allow_sending_without_reply: true } }),
    });
    // A question in reply to the explanation is about the same printer.
    const subject = messageId === undefined ? null : deps.subjects.at(chat.address, messageId);
    if (subject !== null) deps.subjects.answered(chat.address, sent.message_id, subject);
  });

  // Every other button under a notification acts at once, as in every channel.
  for (const pattern of [
    CLEAR_DATA,
    SPOOL_DATA,
    SPOOL_KEPT_DATA,
    SWITCH_OFF_DATA,
    AUTO_DATA,
    BED_EMPTY_DATA,
  ]) {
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
