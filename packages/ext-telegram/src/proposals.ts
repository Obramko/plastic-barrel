import {
  answerProposal,
  type ChannelLink,
  type ChannelRecord,
  PROPOSAL_DATA,
  type Proposal,
  type ProposalAnswer,
  proposalMessage,
  type RecordedMessage,
  text,
} from '@plastic-barrel/channel-kit';
import type { Clock } from '@plastic-barrel/core';
import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import type { LinkCache } from './links.ts';
import { cannotEdit, notModified } from './reminders.ts';

/** How long what was done can still change: an undo, or a printer that takes a pause late. */
const CHANGES_MS = 24 * 3_600_000;
const POLL_MS = 5_000;
/** How often a change that Telegram does not take is tried: about five minutes of polls. */
const TRIES = 60;
/** How many messages with a proposal the bot remembers. */
const KEPT = 500;

export interface ProposalMessagesOptions {
  client: ReturnType<typeof createPlasticBarrelClient>;
  links: Pick<LinkCache, 'get'>;
  clock: Clock;
  /** The bot's API, asked for at each message: the bot itself needs these messages first. */
  api: () => Bot['api'];
  /** Where every message is reported, with its proposal, so a restart finds it again. */
  record?: Pick<ChannelRecord, 'sent' | 'edited'>;
  pollMs?: number;
  onError?: (error: unknown) => void;
}

/** The message that shows a proposal. */
interface Shown {
  address: string;
  messageId: number;
  /** What it shows; null for a message from before a restart. */
  revision: number | null;
}

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  const [oldest] = map.keys();
  if (map.size > KEPT && oldest !== undefined) map.delete(oldest);
}

/**
 * The messages that show what the farm proposed to people of private chats (bot commands spec). A
 * press edits its message into the next state. What changes without the person, such as a pause that
 * a printer took late, comes from the farm's list of news and is edited into the message that shows
 * it, or sent when none does.
 */
export class ProposalMessages {
  readonly #options: ProposalMessagesOptions;
  /** The newest message of each proposal. */
  readonly #shown = new Map<string, Shown>();
  /** The proposal of each message, by `address/messageId`. */
  readonly #ids = new Map<string, string>();
  /** The proposal that waits for a chat's next message, by address. */
  readonly #awaiting = new Map<string, string>();
  /** News that no message shows yet. */
  readonly #due = new Map<string, { view: Proposal & { address: string }; tries: number }>();
  #since: string | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;

  constructor(options: ProposalMessagesOptions) {
    this.#options = options;
  }

  /** Takes up the messages sent before a restart, oldest first. */
  restore(recorded: Pick<RecordedMessage, 'address' | 'ref' | 'proposalId'>[]): void {
    for (const { address, ref, proposalId } of recorded) {
      if (proposalId !== null) this.#keep(proposalId, address, Number(ref), null);
    }
  }

  /** The proposal a message shows; null for any other message. */
  at(address: string, messageId: number): string | null {
    return this.#ids.get(`${address}/${messageId}`) ?? null;
  }

  /** The proposal the next message of a chat answers, once: whatever comes after it is new. */
  takeAwaiting(address: string): string | null {
    const id = this.#awaiting.get(address) ?? null;
    this.#awaiting.delete(address);
    return id;
  }

  /** Sends a proposal; `under` is the person's message it answers, and then it rings at any hour. */
  async send(address: string, view: Proposal, under?: number): Promise<void> {
    const message = proposalMessage(view);
    const sent = await this.#options.api().sendMessage(address, message.text, {
      ...markup(message.rows),
      ...(under === undefined
        ? {}
        : {
            reply_parameters: { message_id: under, allow_sending_without_reply: true },
            disable_notification: false,
          }),
    });
    this.#options.record?.sent(address, sent.message_id, { shelf: 'reply', proposalId: view.id });
    this.#show(view, address, sent.message_id);
  }

  /** A button under a message was pressed; what to say over it, or null. */
  async pressed(
    chat: ChannelLink,
    messageId: number,
    id: string,
    answer: ProposalAnswer,
  ): Promise<string | null> {
    const taken = await answerProposal(this.#options.client, 'telegram', chat, id, answer);
    if ('refused' in taken) return taken.refused;
    await this.#edit(chat.address, messageId, taken.proposal);
    return null;
  }

  /**
   * The person wrote words for a proposal with message `under`. False when it took none, so that
   * the words are a message of their own.
   */
  async typed(chat: ChannelLink, id: string, words: string, under: number): Promise<boolean> {
    const { client, api } = this.#options;
    const taken = await answerProposal(client, 'telegram', chat, id, { text: words });
    const { address } = chat;
    if ('refused' in taken) {
      if (!taken.gone) {
        await api().sendMessage(address, taken.refused, {
          reply_parameters: { message_id: under, allow_sending_without_reply: true },
        });
      }
      return !taken.gone;
    }
    const { proposal } = taken;
    const before = this.#shown.get(id);
    if (proposal.state === 'expired' || proposal.revision === before?.revision) {
      if (proposal.state === 'expired' && before !== undefined) {
        await this.#edit(address, before.messageId, proposal);
      }
      return false;
    }
    await this.send(address, proposal, under);
    // Its question is answered, so the buttons above would do nothing.
    if (before !== undefined) {
      await this.#editing(address, before.messageId, () =>
        api().editMessageReplyMarkup(address, before.messageId),
      );
    }
    return true;
  }

  async start(): Promise<void> {
    await this.#look();
    this.#timer = setInterval(() => void this.#look(), this.#options.pollMs ?? POLL_MS);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /** One look for news at a time; a failure goes to `onError`. */
  #look(): Promise<void> {
    this.#running ??= this.poll()
      .catch((error: unknown) => this.#options.onError?.(error))
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  /** Shows what changed by itself since the last look, a day back at the first one. */
  async poll(): Promise<void> {
    const { client, clock, links, onError } = this.#options;
    this.#since ??= new Date(clock.now().getTime() - CHANGES_MS).toISOString();
    const { data } = await client.GET('/api/channel-links/{channel}/proposals', {
      params: { path: { channel: 'telegram' }, query: { since: this.#since } },
    });
    if (data === undefined) throw new Error('Could not read what changed about the proposals');
    for (const view of data.proposals) {
      this.#since = view.at;
      this.#due.set(view.id, { view, tries: 0 });
    }
    for (const [id, due] of [...this.#due]) {
      try {
        if ((await links.get(due.view.address)) !== null) await this.#tell(due.view);
        this.#due.delete(id);
      } catch (error) {
        due.tries += 1;
        if (due.tries === 1) onError?.(error);
        if (due.tries >= TRIES) this.#due.delete(id);
      }
    }
  }

  async #tell({ address, ...view }: Proposal & { address: string }): Promise<void> {
    const shown = this.#shown.get(view.id);
    if (shown === undefined) await this.send(address, view);
    else await this.#edit(shown.address, shown.messageId, view);
  }

  async #edit(address: string, messageId: number, view: Proposal): Promise<void> {
    // It runs: what came of it follows in a moment.
    if (view.state === 'running') return;
    const known = this.#shown.get(view.id);
    // A press and a look for news may cross; the newer state stays.
    if (known?.messageId === messageId && (known.revision ?? -1) > view.revision) return;
    const message = proposalMessage(view);
    await this.#editing(address, messageId, () =>
      this.#options.api().editMessageText(address, messageId, message.text, markup(message.rows)),
    );
    this.#show(view, address, messageId);
  }

  /** Edits a message; one that shows it already, or that the person deleted, is left as it is. */
  async #editing(address: string, messageId: number, edit: () => Promise<unknown>): Promise<void> {
    try {
      await edit();
      this.#options.record?.edited(address, messageId);
    } catch (error) {
      if (!notModified(error) && !cannotEdit(error)) throw error;
    }
  }

  #show(view: Proposal, address: string, messageId: number): void {
    this.#keep(view.id, address, messageId, view.revision);
    if (view.awaits !== null) this.#awaiting.set(address, view.id);
    else if (this.#awaiting.get(address) === view.id) this.#awaiting.delete(address);
  }

  #keep(id: string, address: string, messageId: number, revision: number | null): void {
    remember(this.#shown, id, { address, messageId, revision });
    remember(this.#ids, `${address}/${messageId}`, id);
  }
}

function markup(rows: ReturnType<typeof proposalMessage>['rows']) {
  return {
    reply_markup: {
      inline_keyboard: rows.map((row) =>
        row.map(({ text: label, data, tone }) => ({
          text: label,
          callback_data: data,
          ...(tone === undefined ? {} : { style: tone }),
        })),
      ),
    },
  };
}

/**
 * The buttons of a proposal in a private chat. Doing what a button says may wait for a printer, so
 * the press is answered when that is over and other messages are handled meanwhile.
 */
export function addProposals(
  bot: Bot,
  deps: {
    links: Pick<LinkCache, 'get'>;
    proposals: ProposalMessages;
    onError?: ((error: unknown) => void) | undefined;
  },
): void {
  bot.callbackQuery(PROPOSAL_DATA, async (ctx) => {
    const messageId = ctx.callbackQuery.message?.message_id;
    const chat = await deps.links.get(String(ctx.chat?.id ?? ''));
    if (chat === null || chat.chatKind !== 'private' || messageId === undefined) {
      return ctx.answerCallbackQuery();
    }
    const [, id = '', revision, choice = ''] = ctx.match;
    void deps.proposals
      .pressed(chat, messageId, id, { revision: Number(revision), choice })
      .catch((error: unknown) => {
        deps.onError?.(error);
        return text(chat.language).apiDown;
      })
      .then((notice) =>
        ctx.answerCallbackQuery(notice === null ? {} : { text: notice, show_alert: true }),
      )
      .catch((error: unknown) => deps.onError?.(error));
    return undefined;
  });
}
