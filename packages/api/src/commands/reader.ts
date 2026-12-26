import { toolModelFor } from '@plastic-barrel/adapter-ai';
import {
  ACCESS_PARTS,
  type Clock,
  commandTexts,
  type Draft,
  type Exchange,
  effectiveSettings,
  fitNames,
  type Language,
  type NameList,
  QuestionLimits,
  readSimple,
  readTyped,
  type SmartReason,
  simplePrompt,
  TextModelError,
  typedPrompt,
  workOut,
} from '@plastic-barrel/core';
import type { AccountRepository, AiConnectionRepository, ProposalMode } from '@plastic-barrel/db';
import { type FarmTools, TOOL_INPUT_MAX, TOOL_INPUTS, toolsFor } from '../ai-clients/tools.ts';
import type { Principal, RouteEntry } from '../auth/plugin.ts';
import { offeredTopics } from '../questions/facts.ts';
import {
  type AiConnectionInUse,
  type AskModelDeps,
  askModel,
  withModel,
} from '../questions/model.ts';
import type { ReadAs } from '../read-as.ts';
import type { SettingsService } from '../settings.ts';
import { BookUnread, FarmBook } from './book.ts';
import type { CommandDesk, ProposalView } from './desk.ts';
import type { CommandContext } from './model.ts';
import { botPerson } from './person.ts';
import { queueNames } from './queue-names.ts';
import { filamentText } from './spools.ts';

/** How many characters of the farm's names go with a command. */
const NAMES_MAX = 12_000;
/** Customers never go to the AI of the bot, as with questions. */
const PARTS = ACCESS_PARTS.filter((part) => part !== 'customers');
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
  outcome: 'proposed' | SmartReason | 'limit' | 'failed';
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
  timeZone: string;
  /** Aborts when nobody waits for the answer any more. */
  signal: AbortSignal;
  /** Whether the documentation can answer what is no command. */
  elsewhere: boolean;
}

/** What a command came to; `question` when it was none and is to be answered as a question. */
export interface GivenAnswer {
  text: string | null;
  proposals: ProposalView[];
  question: boolean;
  /** The message points at a text of somebody else that did not come with it. */
  needsForwarded: boolean;
}

const say = (text: string): GivenAnswer => ({
  text,
  proposals: [],
  question: false,
  needsForwarded: false,
});

/** A command being read. */
interface Reading {
  command: GivenCommand;
  connection: AiConnectionInUse;
  person: Principal;
  entry: CommandLogEntry;
  signal: AbortSignal;
}

const saidIn = ({ message, forwarded }: GivenCommand) => `${message}\n${forwarded ?? ''}`;

function count(entry: CommandLogEntry, input: number, output: number): void {
  entry.requests += 1;
  entry.inputTokens += input;
  entry.outputTokens += output;
}

/** What a reading tool takes: words and nothing else, no longer than one takes. */
function wordsIn(input: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(input).flatMap(([key, value]) =>
      typeof value === 'string' ? [[key, value.slice(0, TOOL_INPUT_MAX)]] : [],
    ),
  );
}

export interface CommandReaderDeps extends AskModelDeps {
  connections: Pick<AiConnectionRepository, 'connectionFor'>;
  accounts: Pick<AccountRepository, 'getUser'>;
  settings: Pick<SettingsService, 'farm'>;
  readAs: ReadAs;
  propose: CommandDesk['propose'];
  tools: Pick<FarmTools, 'call'>;
  routes: readonly RouteEntry[];
  /** How long one command may take. */
  limitMs: number;
  clock: Clock;
  log: (entry: CommandLogEntry) => void;
}

/**
 * Reads what a person wants done from their words, with the AI connection for commands (bot commands
 * spec). It only proposes: the farm asks and shows a card, and a button does it.
 */
export class CommandReader {
  readonly #deps: CommandReaderDeps;
  readonly #smartOnes: QuestionLimits;

  constructor(deps: CommandReaderDeps) {
    this.#deps = deps;
    this.#smartOnes = new QuestionLimits(deps.clock);
  }

  /** The connection for commands; null while they are off. */
  connection(): Promise<AiConnectionInUse | null> {
    return this.#deps.connections.connectionFor('commands');
  }

  async give(command: GivenCommand): Promise<GivenAnswer> {
    const texts = commandTexts(command.language);
    if (command.chat.group) return say(texts.privately);
    if (!command.chat.mayCommand) return say(texts.missing('commands.give'));
    const [connection, person] = await Promise.all([
      this.connection(),
      botPerson(this.#deps.accounts, command.userId),
    ]);
    if (connection === null || person === null) return say(texts.notNow);
    const farm = await this.#deps.settings.farm();
    const wantsSmart = effectiveSettings(farm, {}).commandsMode === 'smart';
    const smart = wantsSmart && this.#takeSmart(command.userId, farm);
    const entry: CommandLogEntry = {
      mode: smart ? 'smart' : 'simple',
      actions: [],
      outcome: 'failed',
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      ms: 0,
    };
    const from = this.#deps.clock.now().getTime();
    const to: Reading = {
      command,
      connection,
      person,
      entry,
      signal: AbortSignal.any([command.signal, AbortSignal.timeout(this.#deps.limitMs)]),
    };
    try {
      const given = await (smart ? this.#smart(to) : this.#simple(to));
      if (!wantsSmart || smart || given.question) return given;
      return { ...given, text: [texts.simpleToday, given.text ?? []].flat().join('\n\n') };
    } catch (error) {
      if (!(error instanceof TextModelError)) throw error;
      // Several steps ran into the time a command has: naming the things makes it shorter.
      if (smart && error.failure === 'timeout') {
        entry.outcome = 'limit';
        return say(texts.tooMuch);
      }
      return say(error.failure === 'bad_answer' ? texts.unread : texts.notNow);
    } finally {
      this.#deps.log({ ...entry, ms: this.#deps.clock.now().getTime() - from });
    }
  }

  /** Counts a smart command, or says that the farm has used up those of the last 24 hours. */
  #takeSmart(userId: string, farm: Awaited<ReturnType<SettingsService['farm']>>): boolean {
    const perFarmDay = effectiveSettings(farm, {}).smartCommandsPerFarmDay;
    return this.#smartOnes.take(userId, { perPersonHour: perFarmDay, perFarmDay }).ok;
  }

  /** Reads the farm step by step with the same tools as the AI clients people connect. */
  async #smart(to: Reading): Promise<GivenAnswer> {
    const { command, connection, person, entry, signal } = to;
    const topics = offeredTopics(this.#deps.routes, person.permissions);
    const all = await this.#names(person);
    const known = new Set(all.flatMap(({ names }) => names.map((name) => name.toLowerCase())));
    const reader = { person, parts: PARTS, topics, timeZone: command.timeZone, signal };
    const texts = commandTexts(command.language);
    const result = await withModel(this.#deps, connection, () =>
      workOut(
        { ...command, names: fitNames(all, saidIn(command), NAMES_MAX) },
        {
          model: toolModelFor(connection.config, this.#deps.fetchFn),
          reads: toolsFor(PARTS, topics).map(({ name, description, input }) => ({
            name,
            description,
            input: TOOL_INPUTS[input],
          })),
          read: (name, input) => this.#deps.tools.call(name, wordsIn(input), reader),
          exists: (name) => known.has(name.trim().toLowerCase()),
          onRequest: ({ input, output }) => count(entry, input, output),
          signal,
        },
      ),
    );
    if (result.kind === 'none') return this.#nothing(result.reason, command, entry);
    if (result.kind === 'limit') {
      entry.outcome = 'limit';
      return say(texts.tooMuch);
    }
    return this.#proposed(result.drafts, to, null);
  }

  /** One request with the farm's names. */
  async #simple(to: Reading): Promise<GivenAnswer> {
    const { command, connection, person, entry, signal } = to;
    const said = saidIn(command);
    const names = fitNames(await this.#names(person), said, NAMES_MAX);
    const answer = await askModel(
      this.#deps,
      connection,
      simplePrompt({ ...command, names }),
      signal,
      { onUsage: ({ input, output }) => count(entry, input, output) },
    );
    const read = readSimple(answer, said);
    if (read.kind === 'none') return this.#nothing(read.reason, command, entry);
    const { oneAtATime } = commandTexts(command.language);
    return this.#proposed([read.draft], to, read.more ? oneAtATime : null);
  }

  async #proposed(drafts: Draft[], to: Reading, text: string | null): Promise<GivenAnswer> {
    const { command, entry } = to;
    const proposals = await this.#deps.propose(
      drafts,
      { userId: command.userId, channel: command.chat.channel, address: command.chat.address },
      { mode: entry.mode, own: command.message, forwarded: command.forwarded },
    );
    entry.outcome = 'proposed';
    entry.actions = drafts.map(({ action }) => action);
    return { text, proposals, question: false, needsForwarded: false };
  }

  /** What to say when a message gives no action. */
  #nothing(reason: SmartReason, command: GivenCommand, entry: CommandLogEntry): GivenAnswer {
    entry.outcome = reason;
    const texts = commandTexts(command.language);
    const says: Record<SmartReason, string> = {
      unclear: texts.unread,
      question: texts.unread,
      new_order: texts.newOrder,
      not_offered: texts.notOffered,
      needs_text: texts.needsText,
      nothing_fits: texts.nothingFits,
    };
    const question = command.elsewhere && (reason === 'question' || reason === 'not_offered');
    return {
      text: question ? null : says[reason],
      proposals: [],
      question,
      needsForwarded: reason === 'needs_text',
    };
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

  /** The names a command may use, as far as the person may see them. */
  async #names(person: Principal): Promise<NameList[]> {
    const book = new FarmBook((url) => this.#deps.readAs(person, url));
    const [
      printers,
      parts,
      products,
      plates,
      locations,
      active,
      paused,
      colours,
      materials,
      filaments,
    ] = await Promise.all([
      seen(book.printers()),
      seen(book.parts()),
      book.products(),
      seen(book.plates()),
      seen(book.locations()),
      book.orders('active'),
      book.orders('paused'),
      book.colours(),
      book.materials(),
      seen(book.filaments().then((all) => all.filaments)),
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
      { title: 'Queues', names: [...new Set(queues.flatMap(queueNames(commandTexts('en'))))] },
      list('Orders', active),
      list('Paused orders', paused),
      { title: 'Paused parts, products and queues', names: [...new Set(stopped)] },
      list('Plates', plates),
      list('Locations', locations),
      list('Colours', colours),
      { title: 'Materials', names: materials },
      { title: 'Filaments', names: [...new Set(filaments.map(filamentText))] },
    ];
  }
}
