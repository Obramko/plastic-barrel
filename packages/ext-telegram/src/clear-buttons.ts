import { type Clock, systemClock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot, Context } from 'grammy';
import type { LinkCache, TelegramLink } from './links.ts';
import { type DoneWhat, doneNote, type Language, text } from './messages.ts';
import type { NotifierOptions } from './notifier.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/**
 * What the buttons under "print finished" and a runout say in their callback data (spec M2c 7,
 * R15): `pb:<action>:<run id>`, `pb:sp:<printer id>` for "Spool replaced" (also "Yes" to "Spool
 * replaced?") and `pb:sk:<printer id>` for "No" to it (main design 4.5.16). Telegram allows 64
 * bytes; an action and an id take at most 45.
 *
 * - `c` Cleared, `r` Cleared, repeat, `x` Rejects… (opens the next buttons),
 * - `all` All rejected, `some` Some rejected.
 */
export type ClearAction = 'c' | 'r' | 'x' | 'all' | 'some';

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const CLEAR_DATA = new RegExp(`^pb:(c|r|x|all|some):(${ID})$`);
export const SPOOL_DATA = new RegExp(`^pb:sp:(${ID})$`);
export const SPOOL_KEPT_DATA = new RegExp(`^pb:sk:(${ID})$`);
/** "Switch off" under a left-on warning and "Back to auto" under a printer left in manual. */
export const SWITCH_OFF_DATA = new RegExp(`^pb:off:(${ID})$`);
export const AUTO_DATA = new RegExp(`^pb:auto:(${ID})$`);

/** The rejects stepper: `pb:s:<run id>:<part index>:<+|->`, and `pb:sd|sb|sn:<run id>` for Done, Back and the label. */
export const STEP_DATA = new RegExp(`^pb:s:(${ID}):(\\d{1,2}):([+-])$`);
export const STEPPER_DATA = new RegExp(`^pb:s([dbn]):(${ID})$`);

export const stepButtonData = (runId: string, part: number, sign: '+' | '-'): string =>
  `pb:s:${runId}:${part}:${sign}`;
export const stepperButtonData = (action: 'd' | 'b' | 'n', runId: string): string =>
  `pb:s${action}:${runId}`;

export const clearButtonData = (action: ClearAction, runId: string): string =>
  `pb:${action}:${runId}`;
export const spoolButtonData = (printerId: string): string => `pb:sp:${printerId}`;
export const spoolKeptButtonData = (printerId: string): string => `pb:sk:${printerId}`;
export const switchOffButtonData = (printerId: string): string => `pb:off:${printerId}`;
export const autoButtonData = (printerId: string): string => `pb:auto:${printerId}`;

/** An inline button: what it says and the callback data it sends. */
export interface Button {
  text: string;
  data: string;
}
export type ButtonRow = Button[];

/** What a person did with a button, for the note it leaves: who and what. */
export interface Done {
  what: DoneWhat;
  who: string;
  /** How many parts were rejected, for `rejects`. */
  count?: number;
}

/**
 * The buttons of one plate or spool under a sent message. `id` is the run a clear names, or the
 * printer a spool change or "Spool replaced?" (`spool_question`) names.
 */
export interface Control {
  kind: 'clear' | 'spool' | 'spool_question' | 'switch_off' | 'auto';
  id: string;
  /** The notification the buttons belong to; its line carries the note once someone pressed. */
  eventId: string;
  printerName: string;
  /** Whether the chat offers the repeat. */
  repeat: boolean;
  /** The rows that stand in place of the buttons while the rejects stepper is open; null otherwise. */
  open: ButtonRow[] | null;
}

/**
 * The rows of buttons for a control; `named` puts the printer's name on every button, for a grouped
 * message, so a press in the wrong row cannot pass for one in the right one.
 */
export function controlRows(language: Language, control: Control, named: boolean): ButtonRow[] {
  const texts = text(language);
  const label = (name: string) => (named ? texts.printerButton(control.printerName, name) : name);
  if (control.kind === 'spool') {
    return [[{ text: label(texts.spoolReplacedButton), data: spoolButtonData(control.id) }]];
  }
  if (control.kind === 'switch_off') {
    return [[{ text: label(texts.switchOffButton), data: switchOffButtonData(control.id) }]];
  }
  if (control.kind === 'auto') {
    return [[{ text: label(texts.backToAutoButton), data: autoButtonData(control.id) }]];
  }
  if (control.kind === 'spool_question') {
    return [
      [
        { text: label(texts.yesButton), data: spoolButtonData(control.id) },
        { text: label(texts.noButton), data: spoolKeptButtonData(control.id) },
      ],
    ];
  }
  if (control.open !== null) return control.open;
  return [
    [
      { text: label(texts.clearedButton), data: clearButtonData('c', control.id) },
      ...(control.repeat
        ? [{ text: label(texts.clearedRepeatButton), data: clearButtonData('r', control.id) }]
        : []),
      { text: label(texts.rejectsButton), data: clearButtonData('x', control.id) },
    ],
  ];
}

/**
 * The most parts the stepper counts: each takes three buttons and Telegram allows 100 in a
 * keyboard, with room left for the message's other buttons.
 */
export const MAX_STEPPER_PARTS = 20;

/** One part of a run the stepper counts: its rejects may go from what the printer skipped up to what the run made. */
export interface StepperPart {
  id: string;
  name: string;
  min: number;
  max: number;
  count: number;
}

/** What the stepper needs of a run (`GET /api/print-runs/{id}`). */
interface StepperRun {
  versionId: string | null;
  source: string;
  yields: Record<string, number>;
  allocation: Array<{ partId: string; partName: string; count: number }>;
  excludedParts: Record<string, number>;
}

/**
 * The parts a run lands, as the server checks rejects against them (`reject_above_yield`): its
 * allocation lines summed, or its yields for a print started from the printer; none for a run with
 * no plate version. Each starts at what the printer skipped, which cannot be taken back.
 */
export function stepperParts(
  run: StepperRun,
  partNames: ReadonlyMap<string, string>,
  anonymous: string,
): StepperPart[] {
  if (run.versionId === null) return [];
  const made = new Map<string, number>();
  // The parts list names every part; the run's own lines win, as in the web dialog.
  const names = new Map(partNames);
  for (const line of run.allocation) names.set(line.partId, line.partName);
  if (run.source === 'printer') {
    for (const [partId, count] of Object.entries(run.yields)) made.set(partId, count);
  } else {
    for (const line of run.allocation) {
      made.set(line.partId, (made.get(line.partId) ?? 0) + line.count);
    }
  }
  // By name, so the rows come in the same order whichever way the run lists its parts.
  return [...made]
    .filter(([, max]) => max > 0)
    .map(([id, max]) => {
      const min = Math.min(run.excludedParts[id] ?? 0, max);
      return { id, name: names.get(id) ?? anonymous, min, max, count: min };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The rows that stand in place of a plate's buttons while its rejects are counted: All rejected
 * and Some rejected, a row for each part with its count and minus and plus, then Done and Back.
 */
export function stepperRows(
  language: Language,
  runId: string,
  parts: readonly StepperPart[],
): ButtonRow[] {
  const texts = text(language);
  return [
    [
      { text: texts.allRejectedButton, data: clearButtonData('all', runId) },
      { text: texts.someRejectedButton, data: clearButtonData('some', runId) },
    ],
    ...parts.map((part, index) => [
      {
        text: texts.stepperPart(part.name, part.count, part.max),
        data: stepperButtonData('n', runId),
      },
      { text: '−', data: stepButtonData(runId, index, '-') },
      { text: '+', data: stepButtonData(runId, index, '+') },
    ]),
    [
      ...(parts.length === 0
        ? []
        : [{ text: texts.doneButton, data: stepperButtonData('d', runId) }]),
      { text: texts.backButton, data: stepperButtonData('b', runId) },
    ],
  ];
}

/** What the bot asks of the message it sent, to change its buttons and the note under a press. */
export interface ControlHost {
  /** Shows `rows` in place of a plate's buttons, or the plate's own again for null; false when the message is not remembered. */
  show(address: string, messageId: number, id: string, rows: ButtonRow[] | null): Promise<boolean>;
  /** Takes the buttons off every copy of the notification and notes who did what; false when the message is not remembered. */
  finish(address: string, messageId: number, id: string, done: Done): Promise<boolean>;
}

/** `send` and `edit` of the notifier through a grammY bot, with the rows as an inline keyboard. */
export function notifierOutbox(api: Bot['api']): Pick<NotifierOptions, 'send' | 'edit'> {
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
    // A message that must ring through quiet hours says so; otherwise quiet hours decide.
    send: (address, message, rows, ring) =>
      api.sendMessage(address, message, {
        ...markup(rows),
        ...(ring === true ? { disable_notification: false } : {}),
      }),
    // An edit without a keyboard takes the old one off, which is what an empty `rows` means.
    edit: (address, messageId, message, rows) =>
      api.editMessageText(address, messageId, message, markup(rows)),
  };
}

/** The run waiting on each printer's plate, by printer id: the token "Cleared" names. */
export function waitingRunsOf(client: Client): () => Promise<ReadonlyMap<string, string>> {
  return async () => {
    const { data } = await client.GET('/api/print-runs', { params: { query: { waiting: true } } });
    if (data === undefined) throw new Error('Could not load the runs waiting for a clear');
    return new Map(
      data.flatMap((run) => (run.printerId === null ? [] : [[run.printerId, run.id] as const])),
    );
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

/** How long the stepper's counts are kept in memory after the last press (M2c R15). */
const STEPPER_MS = 3_600_000;

const OUTCOMES = {
  c: 'good',
  r: 'repeat',
  all: 'all_rejected',
  some: 'some_rejected',
} as const;

const WHAT: Record<keyof typeof OUTCOMES, DoneWhat> = {
  c: 'cleared',
  r: 'repeat',
  all: 'all_rejected',
  some: 'some_rejected',
};

/** How the core answered a press: the status and the code of its error, 0 when it did not answer. */
interface Answer {
  ok: boolean;
  status: number;
  code: string | undefined;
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
      ctx.chat?.type === 'private' ? chat : await deps.links.get(String(ctx.from?.id ?? ''));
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

  async function call(request: () => Promise<Answer>): Promise<Answer> {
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
    let run: StepperRun | null = null;
    let settled = false;
    // The parts list names the parts of a run that has no allocation lines, as in the web dialog.
    const partNames = new Map<string, string>();
    try {
      const { data } = await deps.client.GET('/api/parts');
      for (const part of data ?? []) partNames.set(part.id, part.name);
    } catch (error) {
      deps.onError?.(error);
    }
    const answer = await call(async () => {
      const { data, response, error } = await deps.client.GET('/api/print-runs/{id}', {
        params: { path: { id: runId } },
      });
      if (data !== undefined) {
        run = data;
        settled = data.settledAt !== null || data.state !== 'ended';
      }
      return { ok: response.ok, status: response.status, code: error?.code };
    });
    if (!answer.ok || run === null) {
      await ctx.answerCallbackQuery({ text: clearRefusal(texts, 'x', answer, sender) });
      return;
    }
    if (settled) {
      await ctx.answerCallbackQuery({ text: texts.alreadyCleared });
      return;
    }
    const parts = stepperParts(run, partNames, text(chat.language).aPart);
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
    const count = stepper.parts.reduce((sum, part) => sum + part.count, 0);
    const answer = await call(async () => {
      const { response, error } = await deps.client.POST(
        '/api/channel-links/{channel}/{address}/runs/{runId}/clear',
        {
          params: { path: { channel: 'telegram', address: sender.address, runId } },
          body: { outcome: 'rejects', rejects },
        },
      );
      return { ok: response.ok, status: response.status, code: error?.code };
    });
    if (!answer.ok) {
      return ctx.answerCallbackQuery({ text: clearRefusal(texts, 'done', answer, sender) });
    }
    steppers.delete(key);
    await ctx.answerCallbackQuery({ text: texts.rejectsAnswer(count) });
    await finish(ctx, chat, runId, { what: 'rejects', who: sender.username, count });
  });

  bot.callbackQuery(CLEAR_DATA, async (ctx) => {
    const action = ctx.match[1] as ClearAction;
    const runId = ctx.match[2] as string;
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    const texts = text(sender.language);
    if (action === 'x') {
      if (!sender.permissions.includes('printers.operate')) {
        return ctx.answerCallbackQuery({ text: texts.cannotOperate });
      }
      // Anyone who may operate gets the menu: Some rejected needs no number. The stepper's own
      // buttons and All rejected are refused without prints.reject.
      await openStepper(ctx, chat, sender, runId);
      return;
    }
    const repeat = { started: false };
    const answer = await call(async () => {
      const { data, response, error } = await deps.client.POST(
        '/api/channel-links/{channel}/{address}/runs/{runId}/clear',
        {
          params: { path: { channel: 'telegram', address: sender.address, runId } },
          body: { outcome: OUTCOMES[action] },
        },
      );
      repeat.started = data?.repeat?.started === true;
      return { ok: response.ok, status: response.status, code: error?.code };
    });
    if (!answer.ok) {
      return ctx.answerCallbackQuery({ text: clearRefusal(texts, action, answer, sender) });
    }
    await ctx.answerCallbackQuery({
      text: {
        c: texts.clearedAnswer,
        r: repeat.started ? texts.clearedRepeatAnswer : texts.repeatNotStartedAnswer,
        all: texts.allRejectedAnswer,
        some: texts.someRejectedAnswer,
      }[action],
    });
    await finish(ctx, chat, runId, { what: WHAT[action], who: sender.username });
  });

  bot.callbackQuery(SPOOL_DATA, async (ctx) => {
    const printerId = ctx.match[1] as string;
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    const texts = text(sender.language);
    const answer = await call(async () => {
      const { response, error } = await deps.client.POST(
        '/api/channel-links/{channel}/{address}/printers/{printerId}/spool-replaced',
        { params: { path: { channel: 'telegram', address: sender.address, printerId } } },
      );
      return { ok: response.ok, status: response.status, code: error?.code };
    });
    if (!answer.ok) {
      return ctx.answerCallbackQuery({ text: spoolRefusal(texts, answer) });
    }
    await ctx.answerCallbackQuery({ text: texts.spoolReplacedAnswer });
    await finish(ctx, chat, printerId, { what: 'spool', who: sender.username });
  });

  bot.callbackQuery(SWITCH_OFF_DATA, async (ctx) => {
    const printerId = ctx.match[1] as string;
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    const texts = text(sender.language);
    const answer = await call(async () => {
      const { response, error } = await deps.client.POST(
        '/api/channel-links/{channel}/{address}/printers/{printerId}/switch-off',
        { params: { path: { channel: 'telegram', address: sender.address, printerId } } },
      );
      return { ok: response.ok, status: response.status, code: error?.code };
    });
    if (!answer.ok) return ctx.answerCallbackQuery({ text: controlRefusal(texts, answer) });
    await ctx.answerCallbackQuery({ text: texts.switchedOffAnswer });
    await finish(ctx, chat, printerId, { what: 'switched_off', who: sender.username });
  });

  bot.callbackQuery(AUTO_DATA, async (ctx) => {
    const printerId = ctx.match[1] as string;
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    const texts = text(sender.language);
    const answer = await call(async () => {
      const { response, error } = await deps.client.PUT(
        '/api/channel-links/{channel}/{address}/printers/{printerId}/mode',
        {
          params: { path: { channel: 'telegram', address: sender.address, printerId } },
          body: { mode: 'auto' },
        },
      );
      return { ok: response.ok, status: response.status, code: error?.code };
    });
    if (!answer.ok) return ctx.answerCallbackQuery({ text: controlRefusal(texts, answer) });
    await ctx.answerCallbackQuery({ text: texts.backToAutoAnswer });
    await finish(ctx, chat, printerId, { what: 'auto', who: sender.username });
  });

  bot.callbackQuery(SPOOL_KEPT_DATA, async (ctx) => {
    const printerId = ctx.match[1] as string;
    const pressed = await whoPressed(ctx);
    if (pressed === null) return;
    const { chat, sender } = pressed;
    const texts = text(sender.language);
    const answer = await call(async () => {
      const { response, error } = await deps.client.POST(
        '/api/channel-links/{channel}/{address}/printers/{printerId}/spool-kept',
        { params: { path: { channel: 'telegram', address: sender.address, printerId } } },
      );
      return { ok: response.ok, status: response.status, code: error?.code };
    });
    if (!answer.ok) {
      return ctx.answerCallbackQuery({
        text:
          answer.code === 'no_spool_question' ? texts.noSpoolQuestion : spoolRefusal(texts, answer),
      });
    }
    await ctx.answerCallbackQuery({ text: texts.spoolKeptAnswer });
    await finish(ctx, chat, printerId, { what: 'spool_kept', who: sender.username });
  });
}

type Texts = ReturnType<typeof text>;

/** What the bot says when the core refused a clear. */
function clearRefusal(
  texts: Texts,
  action: ClearAction | 'done',
  answer: Answer,
  sender: TelegramLink,
): string {
  if (answer.status === 403) {
    const mayClear = sender.permissions.includes('printers.operate');
    if (action === 'r' && mayClear) return texts.cannotStart;
    return (action === 'all' || action === 'done' || action === 'x') && mayClear
      ? texts.cannotReject
      : texts.cannotOperate;
  }
  if (answer.code === 'link_not_found') return texts.notLinked;
  // The plate was cleared meanwhile, or the run is gone: either way nothing is left to do.
  if (['stale_clear', 'not_found', 'printer_not_found'].includes(answer.code ?? '')) {
    return texts.alreadyCleared;
  }
  if (answer.code === 'plate_in_use') return texts.plateInUse;
  return texts.apiDown;
}

/** What the bot says when the core refused "Spool replaced". */
/** Why a "Switch off" or "Back to auto" did not go, for the person who pressed (spec 11.2). */
function controlRefusal(texts: Texts, answer: Answer): string {
  if (answer.status === 403) return texts.mayNotDoThat;
  if (answer.code === 'link_not_found') return texts.notLinked;
  if (answer.code === 'printer_not_found') return texts.printerGone;
  if (answer.code === 'printing' || answer.code === 'paused') return texts.stillPrinting;
  return texts.apiDown;
}

function spoolRefusal(texts: Texts, answer: Answer): string {
  if (answer.status === 403) return texts.cannotOperate;
  if (answer.code === 'link_not_found') return texts.notLinked;
  if (answer.code === 'printer_not_found') return texts.printerGone;
  if (answer.code === 'no_filament_known') return texts.noFilamentKnown;
  if (answer.code === 'no_unused_spool') return texts.noUnusedSpool;
  if (answer.code === 'spoolman_unreachable') return texts.spoolmanDown;
  return texts.apiDown;
}
