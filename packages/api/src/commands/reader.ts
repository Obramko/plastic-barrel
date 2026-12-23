import {
  type Clock,
  commandTexts,
  type Exchange,
  fitNames,
  type Language,
  type NameList,
  type NoActionReason,
  readSimple,
  readTyped,
  simplePrompt,
  TextModelError,
  type TextPrompt,
  typedPrompt,
} from '@plastic-barrel/core';
import type { AccountRepository, AiConnectionRepository, ProposalMode } from '@plastic-barrel/db';
import type { Principal } from '../auth/plugin.ts';
import { type AiConnectionInUse, type AskModelDeps, askModel } from '../questions/model.ts';
import type { ReadAs } from '../read-as.ts';
import type { SettingsService } from '../settings.ts';
import { BookUnread, FarmBook } from './book.ts';
import type { CommandDesk, ProposalView } from './desk.ts';
import type { CommandContext } from './model.ts';
import { botPerson } from './person.ts';
import { queueNames } from './queue-names.ts';

/** How many characters of the farm's names go with a command. */
const NAMES_MAX = 12_000;
/** How long the reading of a typed answer may take. */
const TYPED_MS = 30_000;

/** What a person may see of a list: nothing when they may not read it. */
async function seen<T>(list: Promise<T[]>): Promise<T[]> {
  try {
    return await list;
  } catch (error) {
    if (error instanceof BookUnread && error.status === 403) return [];
    throw error;
  }
}

/** What one command cost and came to; nothing the person wrote. */
export interface CommandLogEntry {
  mode: ProposalMode;
  actions: string[];
  outcome: 'proposed' | NoActionReason | 'failed';
  requests: number;
  inputTokens: number;
  outputTokens: number;
  ms: number;
}

export interface GivenCommand {
  userId: string;
  chat: { channel: string; address: string; group: boolean; mayCommand: boolean };
  /** The person's own words. */
  message: string;
  forwarded: string | null;
  earlier: readonly Exchange[];
  subject: string | null;
  /** The local date and time in words. */
  now: string;
  language: Language;
  signal: AbortSignal;
  /** Whether the documentation can answer what is no command. */
  elsewhere: boolean;
}

/** What a command came to; `question` when it was none and is to be answered as a question. */
export interface GivenAnswer {
  text: string | null;
  proposals: ProposalView[];
  question: boolean;
}

export interface CommandReaderDeps extends AskModelDeps {
  connections: Pick<AiConnectionRepository, 'connectionFor'>;
  accounts: Pick<AccountRepository, 'getUser'>;
  settings: Pick<SettingsService, 'farm'>;
  readAs: ReadAs;
  propose: CommandDesk['propose'];
  clock: Clock;
  log: (entry: CommandLogEntry) => void;
}

/**
 * Reads what a person wants done from their words, with the AI connection for commands (bot commands
 * spec). It only proposes: the farm asks and shows a card, and a button does it.
 */
export class CommandReader {
  readonly #deps: CommandReaderDeps;

  constructor(deps: CommandReaderDeps) {
    this.#deps = deps;
  }

  /** The connection for commands; null while they are off. */
  connection(): Promise<AiConnectionInUse | null> {
    return this.#deps.connections.connectionFor('commands');
  }

  async give(command: GivenCommand): Promise<GivenAnswer> {
    const texts = commandTexts(command.language);
    const say = (text: string): GivenAnswer => ({ text, proposals: [], question: false });
    if (command.chat.group) return say(texts.privately);
    if (!command.chat.mayCommand) return say(texts.missing('commands.give'));
    const [connection, person] = await Promise.all([
      this.connection(),
      botPerson(this.#deps.accounts, command.userId),
    ]);
    if (connection === null || person === null) return say(texts.notNow);
    const entry: CommandLogEntry = {
      mode: 'simple',
      actions: [],
      outcome: 'failed',
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      ms: 0,
    };
    const from = this.#deps.clock.now().getTime();
    try {
      return await this.#simple(command, connection, person, entry);
    } catch (error) {
      if (!(error instanceof TextModelError)) throw error;
      return say(error.failure === 'bad_answer' ? texts.unread : texts.notNow);
    } finally {
      this.#deps.log({ ...entry, ms: this.#deps.clock.now().getTime() - from });
    }
  }

  /** One request with the farm's names. */
  async #simple(
    command: GivenCommand,
    connection: AiConnectionInUse,
    person: Principal,
    entry: CommandLogEntry,
  ): Promise<GivenAnswer> {
    const texts = commandTexts(command.language);
    const said = `${command.message}\n${command.forwarded ?? ''}`;
    const names = fitNames(await this.#names(person), said, NAMES_MAX);
    const answer = await this.#ask(
      connection,
      simplePrompt({ ...command, names }),
      command.signal,
      entry,
    );
    const read = readSimple(answer, said);
    if (read.kind === 'none') return this.#nothing(read.reason, command, entry);
    const proposals = await this.#deps.propose(
      [read.draft],
      { userId: command.userId, channel: command.chat.channel, address: command.chat.address },
      { mode: 'simple', own: command.message, forwarded: command.forwarded },
    );
    entry.outcome = 'proposed';
    entry.actions = [read.draft.action];
    return { text: read.more ? texts.oneAtATime : null, proposals, question: false };
  }

  /** What to say when a message gives no action. */
  #nothing(reason: NoActionReason, command: GivenCommand, entry: CommandLogEntry): GivenAnswer {
    entry.outcome = reason;
    const texts = commandTexts(command.language);
    const says: Record<NoActionReason, string> = {
      unclear: texts.unread,
      question: texts.unread,
      new_order: texts.newOrder,
      not_offered: texts.notOffered,
      needs_text: texts.needsText,
    };
    const question = command.elsewhere && (reason === 'question' || reason === 'not_offered');
    return { text: question ? null : says[reason], proposals: [], question };
  }

  /** What a typed answer means that is neither a number nor a name of the farm. */
  async readAnswer(
    text: string,
    question: string,
    ctx: CommandContext,
  ): Promise<{ count: number | null; names: string[] } | null> {
    const connection = await this.connection();
    if (connection === null) return null;
    const names = fitNames(await this.#names(ctx.person), text, NAMES_MAX);
    const prompt = typedPrompt({ question, message: text, names });
    try {
      return readTyped(
        await askModel(this.#deps, connection, prompt, AbortSignal.timeout(TYPED_MS)),
      );
    } catch (error) {
      if (error instanceof TextModelError) return null;
      throw error;
    }
  }

  #ask(
    connection: AiConnectionInUse,
    prompt: TextPrompt,
    signal: AbortSignal,
    entry: CommandLogEntry,
  ): Promise<string> {
    entry.requests += 1;
    return askModel(this.#deps, connection, prompt, signal, ({ input, output }) => {
      entry.inputTokens += input;
      entry.outputTokens += output;
    });
  }

  /** The names a command may use, as far as the person may see them. */
  async #names(person: Principal): Promise<NameList[]> {
    const book = new FarmBook((url) => this.#deps.readAs(person, url));
    const [printers, parts, products, plates, locations, active, paused, colours, materials] =
      await Promise.all([
        seen(book.printers()),
        seen(book.parts()),
        book.products(),
        seen(book.plates()),
        seen(book.locations()),
        book.orders('active'),
        book.orders('paused'),
        book.colours(),
        book.materials(),
      ]);
    const queues = (await Promise.all(locations.map(({ id }) => book.queuesAt(id)))).flat();
    const pauses = await seen(book.pauses());
    const all = [
      ...parts,
      ...products,
      ...queues.map(({ id, name }) => ({ id, name: name ?? '' })),
    ];
    const stopped = pauses.flatMap(({ targetId }) => {
      const name = all.find(({ id }) => id === targetId)?.name;
      return name === undefined || name === '' ? [] : [name];
    });
    const list = (title: string, items: readonly { name: string }[]) => ({
      title,
      names: [...new Set(items.map(({ name }) => name))],
    });
    return [
      list('Printers', printers),
      list('Parts', parts),
      list('Products', products),
      { title: 'Queues', names: [...new Set(queues.flatMap(queueNames))] },
      list('Orders', active),
      list('Paused orders', paused),
      { title: 'Paused parts, products and queues', names: [...new Set(stopped)] },
      list('Plates', plates),
      list('Locations', locations),
      list('Colours', colours),
      { title: 'Materials', names: materials },
    ];
  }
}
