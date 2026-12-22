import {
  answerShiftEnd,
  BUTTON_DATA,
  type ChannelLink,
  type ChannelRecord,
  CLEAR_DATA,
  CONFIRM_DATA,
  type ControlHost,
  clearButtonData,
  connectText,
  controlPressOf,
  DETAILS_DATA,
  doneNote,
  isPresenceCommand,
  type Language,
  languageOf,
  MAX_STEPPER_PARTS,
  PRESENCE_OPTION_DATA,
  PresenceFlow,
  pressAction,
  pressControl,
  pressOnMyWay,
  pressVisit,
  QUIET_DATA,
  quietChoiceBody,
  quietRows,
  quietStateText,
  quietText,
  REPAIR_DATA,
  REPAIR_OPEN_DATA,
  REPAIR_REASONS,
  rejectableParts,
  repairButtonData,
  SHIFT_END_DATA,
  STEPPER_DATA,
  StartConfirmation,
  type StepperMode,
  type StepperPart,
  shiftEndAnswerOf,
  shiftEndText,
  shiftEndZone,
  statusReply,
  stepperButtonData,
  text,
  typedShiftEnd,
  VISIT_DATA,
  visitAnswerOf,
} from '@plastic-barrel/channel-kit';
import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { CHANNEL } from './bot.ts';
import {
  closeDialog,
  dialogButton,
  formValue,
  formValues,
  messageOf,
  openDialog,
  pressedData,
  pressedMessage,
  updateMessage,
} from './cards.ts';
import type { Card, CardWidget, ChatEvent, ChatMessage } from './chat-types.ts';
import type { Command } from './commands.ts';
import type { ChatOutbox } from './outbox.ts';
import type { SpacePresence } from './space-presence.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

export interface DirectMessagesDeps {
  client: Client;
  outbox: ChatOutbox;
  clock: Clock;
  /** The farm's public address, for links to a printer's page; none while it is not set. */
  publicUrl: () => Promise<string | null>;
  /** The notifier, which sent the messages with the clear and spool buttons and takes them off. */
  buttons?: ControlHost;
  /** Where every press and every answer is reported (notifications plan R2). */
  record?: ChannelRecord;
  /** Called after someone said they are on the way or took it back, so reminders are edited. */
  onOnMyWayChange?: () => Promise<void> | void;
  /** Called after someone said so with a button in a space, so its day thread hears of it. */
  onSpaceOnMyWay?: (
    space: ChannelLink,
    sender: ChannelLink,
    going: boolean,
  ) => Promise<void> | void;
  /** The presence buttons of a space's day thread (Google spec 8.3). */
  spacePresence?: SpacePresence;
  /** Called after someone answered the question until when, so its message is edited. */
  onShiftEndAnswer?: () => Promise<void> | void;
  onError?: (error: unknown) => void;
}

/** The name of a dialog input that holds the rejects of one part. */
const rejectsInput = (partId: string) => `rejects:${partId}`;
/** The name of the dialog input that holds a time. */
const TIME_INPUT = 'time';
/** The checkboxes and the note of the repair dialog. */
const REASONS_INPUT = 'repair_reasons';
const NOTE_INPUT = 'repair_note';
/** A dropdown offers at most this many counts; a part that may have more gets a text field. */
const MAX_ITEMS = 100;

/**
 * What the bot does in a linked direct message (Google spec 7.5, 7.6): commands, typed or from the
 * console's list, and the buttons of its messages. It answers like the Telegram bot in a private
 * chat, through the channel kit, so both say the same.
 *
 * New messages go out through the Chat API, so the record knows them by name; a press answers
 * with `UPDATE_MESSAGE` when its message changes, or with a dialog where a choice follows: the
 * counts of rejects, or another time until when. The answer to a dialog closes it with a short
 * note, and the message changes through the API.
 */
export class DirectMessages {
  readonly #deps: DirectMessagesDeps;
  readonly #presence: PresenceFlow;

  constructor(deps: DirectMessagesDeps) {
    this.#deps = deps;
    this.#presence = new PresenceFlow({ client: deps.client, channel: CHANNEL, clock: deps.clock });
  }

  /**
   * Answers an event in the chat linked as `chat`, from the person whose own chat is `sender` (the
   * chat itself in a direct message); null when the answer went out on its own. In a space only
   * commands and presses are read (Google spec 8.5), and answers go to the thread they came from.
   */
  async handle(
    event: ChatEvent,
    chat: ChannelLink,
    command: Command | null,
    sender: ChannelLink = chat,
  ): Promise<ChatMessage | null> {
    if (event.type === 'CARD_CLICKED') return this.#press(event, chat, sender);
    if (command !== null) {
      await this.#command(event, chat, command, sender);
      return null;
    }
    if (event.type !== 'MESSAGE' || chat.chatKind === 'group') return null;
    const typed = event.message?.argumentText ?? event.message?.text ?? '';
    if (this.#presence.awaitsText(chat.address)) {
      const answer = await this.#presence.typed(chat, chat.language, chat.address, typed);
      if (answer !== null) {
        await this.#reply(chat.address, answer);
        return null;
      }
    }
    await this.#reply(chat.address, connectText(chat.language).help);
    return null;
  }

  /** Posts an answer to the chat and records it; in a space, in the thread `thread`. */
  async #reply(
    address: string,
    message: string,
    rows: Parameters<typeof messageOf>[1] = [],
    thread?: string,
  ): Promise<string> {
    const body = messageOf(message, rows);
    const name = await this.#deps.outbox.reply(
      address,
      thread === undefined ? body : { ...body, thread: { name: thread } },
    );
    this.#deps.record?.sent(address, name, { shelf: 'reply' });
    return name;
  }

  /**
   * Tells the person who pressed something about their press: in their direct message, or in a
   * space as a message only they see, in the thread of the pressed message (Google spec 1.6).
   */
  async #tell(event: ChatEvent, chat: ChannelLink, notice: string): Promise<void> {
    if (chat.chatKind !== 'group') {
      await this.#reply(chat.address, notice);
      return;
    }
    const thread = event.message?.thread?.name;
    await this.#deps.outbox.reply(chat.address, {
      text: notice,
      privateMessageViewer: { name: event.user?.name ?? '' },
      ...(thread === undefined ? {} : { thread: { name: thread } }),
    });
  }

  async #command(
    event: ChatEvent,
    chat: ChannelLink,
    command: Command,
    sender: ChannelLink,
  ): Promise<void> {
    const name = command.name;
    const thread = chat.chatKind === 'group' ? event.message?.thread?.name : undefined;
    const say = (message: string, rows: Parameters<typeof messageOf>[1] = []) =>
      this.#reply(chat.address, message, rows, thread);
    if (isPresenceCommand(name)) {
      const fallback = languageOf(event.common?.userLocale);
      const answer = await this.#presence.command(chat, fallback, name, command.args);
      const sent = await say(answer.text, answer.rows);
      answer.asked?.(sent);
      return;
    }
    switch (name) {
      case 'status':
        await say(await statusReply(this.#deps.client, chat, this.#deps.clock));
        return;
      case 'confirm': {
        // In a space, a confirmation acts for the person who asked, through their own direct
        // message; without one there is nobody to act for.
        if (chat.chatKind === 'group' && sender.chatKind !== 'private') {
          await say(connectText(chat.language).connectSenderNoChat);
          return;
        }
        const reply = await (await this.#confirmation()).command(chat, sender, command.args);
        await say(reply.text, reply.rows);
        return;
      }
      case 'quiet': {
        if (chat.chatKind === 'group') {
          await say(quietText(chat.language).personal);
          return;
        }
        const { data } = await this.#deps.client.GET(
          '/api/channel-links/{channel}/{address}/quiet-until',
          { params: { path: { channel: CHANNEL, address: chat.address } } },
        );
        if (data === undefined) {
          await say(quietText(chat.language).failed);
          return;
        }
        await say(
          quietStateText(chat.language, data, this.#deps.clock.now()),
          quietRows(chat.language, data),
        );
        return;
      }
      default:
        // /help, /link without a code in a chat that is linked already, and anything unknown.
        await say(connectText(chat.language).help);
    }
  }

  async #confirmation(): Promise<StartConfirmation> {
    const webUrl = await this.#deps.publicUrl().catch(() => null);
    return new StartConfirmation({
      client: this.#deps.client,
      channel: CHANNEL,
      clock: this.#deps.clock,
      ...(webUrl === null ? {} : { webUrl }),
      ...(this.#deps.onError === undefined ? {} : { onError: this.#deps.onError }),
    });
  }

  /** A click on a button of one of the bot's messages, or of one of its dialogs. */
  async #press(
    event: ChatEvent,
    chat: ChannelLink,
    sender: ChannelLink,
  ): Promise<ChatMessage | null> {
    const data = pressedData(event);
    if (data === null) return null;
    const message = pressedMessage(event);
    this.#deps.record?.pressed({
      address: chat.address,
      actor: event.user?.name ?? '',
      messageId: message,
      action: pressAction(data),
    });
    const presence = this.#deps.spacePresence;
    if (presence?.handles(data) === true && chat.chatKind === 'group') {
      const { answer, notice } = await presence.press(event, chat, sender, data);
      if (notice !== undefined) await this.#tell(event, chat, notice);
      return answer;
    }
    const inDialog = event.isDialogEvent === true;
    const dialogSubmit = inDialog && event.dialogEventType !== 'REQUEST_DIALOG';
    const outbox = this.#deps.outbox;
    // A dialog's answer closes it, so the message it came from changes through the API.
    if (dialogSubmit) {
      return outbox.inDialog(() => this.#dialogPress(event, chat, sender, data, message));
    }
    const { result, update } = await outbox.pressed(chat.address, message, () =>
      this.#act(event, chat, sender, data, message),
    );
    if (result !== null && 'dialog' in result) return result.dialog;
    if (update === null) return null;
    if (message !== null) this.#deps.record?.edited(chat.address, message);
    return updateMessage(update);
  }

  /**
   * What a press outside a dialog does. Edits of the pressed message become the answer's update;
   * a refusal goes out as a message of its own. Returns a dialog to open instead, or nothing.
   */
  async #act(
    event: ChatEvent,
    chat: ChannelLink,
    sender: ChannelLink,
    data: string,
    message: string | null,
  ): Promise<{ dialog: ChatMessage } | null> {
    const texts = text(chat.language);
    const fallback = languageOf(event.common?.userLocale);

    const clear = CLEAR_DATA.exec(data);
    if (clear !== null && clear[1] === 'x') {
      return this.#rejectsDialog(event, chat, sender, clear[2] as string, message, 'clear');
    }
    const details = DETAILS_DATA.exec(data);
    if (details !== null) {
      return this.#rejectsDialog(event, chat, sender, details[1] as string, message, 'details');
    }

    const control = controlPressOf(data);
    if (control !== null) {
      const result = await pressControl(
        this.#deps.client,
        CHANNEL,
        chat,
        sender,
        control,
        this.#deps.onError,
      );
      if (result.done !== undefined && message !== null) {
        await this.#finish(event, chat, message, result.done.id, result.done.done);
      }
      // A refusal, or a repeat that did not start, says so; the note on the line says the rest.
      if (!result.ok || result.notice === texts.repeatNotStartedAnswer) {
        await this.#tell(event, chat, result.notice);
      }
      return null;
    }

    const confirm = CONFIRM_DATA.exec(data);
    if (confirm !== null) {
      const confirmation = await this.#confirmation();
      const result = await confirmation.press(
        chat,
        sender,
        confirm[1] as string,
        confirm[2] === 's',
        confirm[3],
      );
      if (!result.ok) {
        await this.#tell(event, chat, result.notice);
        return null;
      }
      // The list as it stands now: the confirmed start has left it.
      if (message !== null) {
        const list = await confirmation.command(chat, sender, '');
        await this.#deps.outbox.edit(chat.address, message, messageOf(list.text, list.rows));
      }
      return null;
    }

    const quiet = QUIET_DATA.exec(data);
    if (quiet !== null) {
      const now = this.#deps.clock.now();
      const { data: state } = await this.#deps.client.PUT(
        '/api/channel-links/{channel}/{address}/quiet-until',
        {
          params: { path: { channel: CHANNEL, address: chat.address } },
          body: quietChoiceBody(quiet[1] ?? '', now),
        },
      );
      if (state === undefined) {
        await this.#tell(event, chat, quietText(chat.language).failed);
        return null;
      }
      if (message !== null) {
        await this.#deps.outbox.edit(
          chat.address,
          message,
          messageOf(quietStateText(chat.language, state, now), quietRows(chat.language, state)),
        );
      }
      return null;
    }

    const option = PRESENCE_OPTION_DATA.exec(data);
    if (option !== null) {
      const result = await this.#presence.option(
        chat,
        fallback,
        chat.address,
        message,
        Number(option[1]),
      );
      if ('notice' in result) await this.#tell(event, chat, result.notice);
      else if (message !== null) {
        await this.#deps.outbox.edit(chat.address, message, messageOf(result.edit, result.rows));
      }
      return null;
    }

    const shiftEnd = SHIFT_END_DATA.exec(data);
    if (shiftEnd !== null) {
      const [, locationId = '', kind = '', minute] = shiftEnd;
      const body = shiftEndAnswerOf(kind, minute);
      if (body === null) return { dialog: this.#timeDialog(chat.language, data, message) };
      if (await answerShiftEnd(this.#deps.client, CHANNEL, chat.address, locationId, body)) {
        await this.#deps.onShiftEndAnswer?.();
      } else {
        await this.#tell(event, chat, shiftEndText(chat.language).closed);
      }
      return null;
    }

    const way = BUTTON_DATA.exec(data);
    if (way !== null) {
      const going = way[1] === undefined;
      const result = await pressOnMyWay(
        this.#deps.client,
        CHANNEL,
        chat,
        sender,
        going,
        way[2],
        this.#deps.onError,
      );
      if (result.ok) {
        await this.#deps.onOnMyWayChange?.();
        if (chat.chatKind === 'group') await this.#deps.onSpaceOnMyWay?.(chat, sender, going);
      } else {
        await this.#tell(event, chat, result.notice);
      }
      return null;
    }

    // The answers under a visit message (notifications design 5.1, 5.3, plan R11).
    const visit = VISIT_DATA.exec(data);
    const answer = visit === null ? null : visitAnswerOf(visit[1] ?? '');
    if (visit !== null && answer !== null) {
      const result = await pressVisit(
        this.#deps.client,
        CHANNEL,
        chat,
        sender,
        answer,
        visit[2] ?? '',
        this.#deps.onError,
      );
      if (result.ok) {
        await this.#deps.onOnMyWayChange?.();
        const going = answer === 'going' || answer === 'going_now';
        if (chat.chatKind === 'group' && (going || answer === 'not_going')) {
          await this.#deps.onSpaceOnMyWay?.(chat, sender, going);
        }
      } else {
        await this.#tell(event, chat, result.notice);
      }
      return null;
    }
    return null;
  }

  /** A button of a dialog: the rejects counted, a clear chosen in it, or another time. */
  async #dialogPress(
    event: ChatEvent,
    chat: ChannelLink,
    sender: ChannelLink,
    data: string,
    message: string | null,
  ): Promise<ChatMessage> {
    const texts = text(chat.language);
    const repairOpen = REPAIR_OPEN_DATA.exec(data);
    if (repairOpen !== null)
      return this.#repairDialog(chat.language, repairOpen[1] as string, message);
    const repair = REPAIR_DATA.exec(data);
    if (repair !== null) {
      const runId = repair[2] as string;
      if (repair[1] !== 'd') return closeDialog(texts.questionExpired);
      const note = (formValue(event, NOTE_INPUT) ?? '').trim();
      const ticked = new Set(formValues(event, REASONS_INPUT));
      // A note means "Other", ticked or not: the server keeps a note only with it.
      if (note !== '') ticked.add('other');
      const reasons = REPAIR_REASONS.filter((reason) => ticked.has(reason));
      const result = await pressControl(
        this.#deps.client,
        CHANNEL,
        chat,
        sender,
        { kind: 'repair', runId, reasons, note: note === '' ? null : note },
        this.#deps.onError,
      );
      if (result.done !== undefined && message !== null) {
        await this.#finish(event, chat, message, runId, result.done.done);
      }
      return closeDialog(result.notice);
    }
    const stepper = STEPPER_DATA.exec(data);
    if (stepper !== null && (stepper[1] === 'd' || stepper[1] === 'e')) {
      const runId = stepper[2] as string;
      // Done of a run cleared already says so in its data, so it never clears a plate.
      const mode = stepper[1] === 'e' ? 'details' : 'clear';
      const found = await rejectableParts(
        this.#deps.client,
        runId,
        chat,
        sender,
        this.#deps.onError,
        mode,
      );
      if ('notice' in found) return closeDialog(found.notice);
      const rejects = Object.fromEntries(
        found.parts.map((part) => [
          part.id,
          countOf(formValue(event, rejectsInput(part.id)), part),
        ]),
      );
      const result = await pressControl(
        this.#deps.client,
        CHANNEL,
        chat,
        sender,
        { kind: mode === 'details' ? 'details' : 'rejects', runId, rejects },
        this.#deps.onError,
      );
      if (result.done !== undefined && message !== null) {
        await this.#finish(event, chat, message, runId, result.done.done);
      }
      return closeDialog(result.notice);
    }

    const control = controlPressOf(data);
    if (control !== null) {
      const result = await pressControl(
        this.#deps.client,
        CHANNEL,
        chat,
        sender,
        control,
        this.#deps.onError,
      );
      if (result.done !== undefined && message !== null) {
        await this.#finish(event, chat, message, result.done.id, result.done.done);
      }
      return closeDialog(result.notice);
    }

    const shiftEnd = SHIFT_END_DATA.exec(data);
    if (shiftEnd !== null) {
      const locationId = shiftEnd[1] ?? '';
      const answers = shiftEndText(chat.language);
      const zone = await shiftEndZone(this.#deps.client, CHANNEL, chat.address, locationId);
      const until = typedShiftEnd(formValue(event, TIME_INPUT) ?? '', zone, this.#deps.clock.now());
      if (until === null) return closeDialog(answers.notATime, 'INVALID_ARGUMENT');
      const body = { answer: 'time' as const, until };
      if (!(await answerShiftEnd(this.#deps.client, CHANNEL, chat.address, locationId, body))) {
        return closeDialog(answers.closed);
      }
      await this.#deps.onShiftEndAnswer?.();
      return closeDialog(texts.doneButton);
    }
    return closeDialog(texts.questionExpired);
  }

  /**
   * Takes the buttons off after a press and notes who did what: through the notifier, which edits
   * every copy of the notification, else on the pressed message alone, whose text it reads from
   * the event.
   */
  async #finish(
    event: ChatEvent,
    chat: ChannelLink,
    message: string,
    id: string,
    done: Parameters<ControlHost['finish']>[3],
  ): Promise<void> {
    if (await this.#deps.buttons?.finish(chat.address, message, id, done)) return;
    const shown = event.message?.name === message ? event.message.text : undefined;
    if (shown === undefined) return;
    const note = doneNote(chat.language, done.what, done.who, done.count);
    await this.#deps.outbox.edit(chat.address, message, messageOf(`${shown}\n✓ ${note}`));
  }

  /**
   * The dialog of "Rejects…": All rejected and Some rejected, and the count of each part the run
   * made with Done. A run with too many parts gets the two answers only; one that no longer waits
   * gets a message that says so. Under "say how many parts were rejected" (`details`) the plate is
   * cleared already, so the dialog has the counts and Done alone, and a run with too many parts
   * gets a message that sends the person to the app.
   */
  async #rejectsDialog(
    event: ChatEvent,
    chat: ChannelLink,
    sender: ChannelLink,
    runId: string,
    message: string | null,
    asked: StepperMode,
  ): Promise<{ dialog: ChatMessage } | null> {
    const texts = text(sender.language);
    const needs = asked === 'details' ? 'prints.reject' : 'printers.operate';
    if (!sender.permissions.includes(needs)) {
      await this.#tell(event, chat, asked === 'details' ? texts.cannotReject : texts.cannotOperate);
      return null;
    }
    const found = await rejectableParts(
      this.#deps.client,
      runId,
      chat,
      sender,
      this.#deps.onError,
      asked,
    );
    if ('notice' in found) {
      await this.#tell(event, chat, found.notice);
      return null;
    }
    const tooMany = found.parts.length > MAX_STEPPER_PARTS;
    if (asked === 'details' && tooMany) {
      await this.#tell(event, chat, texts.tooManyPartsDetails);
      return null;
    }
    const parts = tooMany ? [] : found.parts;
    const body: Card = {
      header: { title: texts.rejectsButton.replace(/…$/, '') },
      sections: [
        // A run cleared already gets no All rejected and Some rejected.
        ...(asked === 'details'
          ? []
          : [
              {
                widgets: [
                  ...(tooMany ? [{ textParagraph: { text: escapeHtml(texts.tooManyParts) } }] : []),
                  {
                    buttonList: {
                      buttons: [
                        dialogButton(
                          texts.allRejectedButton,
                          clearButtonData('all', runId),
                          message,
                        ),
                        dialogButton(
                          texts.someRejectedButton,
                          clearButtonData('some', runId),
                          message,
                        ),
                      ],
                    },
                  },
                  // "Repair, all rejected" rejects every part too, so it needs prints.reject.
                  ...(sender.permissions.includes('prints.reject')
                    ? [
                        {
                          buttonList: {
                            buttons: [
                              dialogButton(
                                texts.repairButton,
                                repairButtonData('p', runId),
                                message,
                                'repair',
                              ),
                            ],
                          },
                        },
                      ]
                    : []),
                ],
              },
            ]),
        ...(parts.length === 0
          ? []
          : [
              {
                widgets: [
                  ...parts.map((part) => partInput(part)),
                  {
                    buttonList: {
                      buttons: [
                        dialogButton(
                          texts.doneButton,
                          stepperButtonData(asked === 'details' ? 'e' : 'd', runId),
                          message,
                        ),
                      ],
                    },
                  },
                ],
              },
            ]),
      ],
    };
    return { dialog: openDialog(body) };
  }

  /**
   * The dialog of "Repair, all rejected" (clear-to-repair spec 6.4): the reasons as checkboxes and a
   * note for "Other", as in the app, then Done.
   */
  #repairDialog(language: Language, runId: string, message: string | null): ChatMessage {
    const texts = text(language);
    return openDialog({
      header: { title: texts.repairButton },
      sections: [
        {
          widgets: [
            {
              selectionInput: {
                name: REASONS_INPUT,
                label: texts.repairReasonsLabel,
                type: 'CHECK_BOX',
                items: REPAIR_REASONS.map((reason) => ({
                  text: texts.repairReason[reason],
                  value: reason,
                })),
              },
            },
            { textInput: { name: NOTE_INPUT, label: texts.repairNoteLabel, type: 'SINGLE_LINE' } },
            {
              buttonList: {
                buttons: [
                  dialogButton(
                    texts.repairDoneButton,
                    repairButtonData('d', runId),
                    message,
                    'done',
                  ),
                ],
              },
            },
          ],
        },
      ],
    });
  }

  /** The dialog of "Other time" under the question until when: one field for the time. */
  #timeDialog(language: Language, data: string, message: string | null): ChatMessage {
    const answers = shiftEndText(language);
    return openDialog({
      sections: [
        {
          widgets: [
            {
              textInput: {
                name: TIME_INPUT,
                label: answers.typeTime,
                type: 'SINGLE_LINE',
                hintText: '20:15',
              },
            },
            { buttonList: { buttons: [dialogButton(text(language).doneButton, data, message)] } },
          ],
        },
      ],
    });
  }
}

/** The field for one part's rejects: a dropdown of the counts it may have, else a text field. */
function partInput(part: StepperPart): CardWidget {
  const name = rejectsInput(part.id);
  if (part.max - part.min + 1 > MAX_ITEMS) {
    return { textInput: { name, label: part.name, type: 'SINGLE_LINE', value: String(part.min) } };
  }
  const items = [];
  for (let count = part.min; count <= part.max; count++) {
    items.push({
      text: `${count}/${part.max}`,
      value: String(count),
      ...(count === part.count ? { selected: true } : {}),
    });
  }
  return { selectionInput: { name, label: part.name, type: 'DROPDOWN', items } };
}

/** The count entered for a part, kept between what the printer skipped and what the run made. */
function countOf(entered: string | null, part: StepperPart): number {
  const value = Number.parseInt(entered ?? '', 10);
  if (!Number.isFinite(value)) return part.min;
  return Math.min(part.max, Math.max(part.min, value));
}

/** Text for a card, where `<`, `>` and `&` would read as markup. */
export function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
